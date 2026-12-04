import { createAPIClient } from "./trpc-client";
import type { TrpcLikeClientOptions } from "./trpc-client";
import type { APIClient } from "./typed-procedures";

const DEFAULT_CLIENT_KEY = "default";
const registeredClients = new Map<string, APIClient>();
const clientNames = new Map<string, string>();
let defaultClientId = `short:${DEFAULT_CLIENT_KEY}`;

function keyParts(key: string): { id: string; name: string } {
  if (key.length <= 20) return { id: `short:${key}`, name: key };

  // shortcut: 64-bit FNV-1a can collide; use a cryptographic digest if this becomes a security boundary.
  let hash = 0xcbf29ce484222325n;
  for (let i = 0; i < key.length; i++) {
    hash ^= BigInt(key.charCodeAt(i));
    hash = BigInt.asUintN(64, hash * 0x100000001b3n);
  }
  const digest = hash.toString(36);
  return { id: `long:${digest}`, name: `h:${digest}` };
}

function defaultOptions(): TrpcLikeClientOptions {
  const env = (globalThis as typeof globalThis & {
    process?: { env?: Record<string, string | undefined> };
  }).process?.env;
  const apiKey = env?.WARERA_API_KEY;
  return apiKey ? { apiKey } : {};
}

/** Register and return a reusable client. The first options for a key win. */
export function initAPIClient(
  options?: TrpcLikeClientOptions,
  key = DEFAULT_CLIENT_KEY,
  isDefault = true
): APIClient {
  const { id, name } = keyParts(key);
  const existingName = clientNames.get(name);
  if (existingName && existingName !== id) {
    throw new Error(`Client key collides with another registered client: ${name}`);
  }

  let apiClient = registeredClients.get(id);
  if (!apiClient) {
    apiClient = createAPIClient(options);
    registeredClients.set(id, apiClient);
    clientNames.set(name, id);
  }
  if (isDefault) defaultClientId = id;
  return apiClient;
}

function getDefaultClient(): APIClient {
  const current = registeredClients.get(defaultClientId);
  if (current) return current;
  return initAPIClient(defaultOptions(), DEFAULT_CLIENT_KEY, true);
}

function createLazyDefaultClient(parts: string[] = []): any {
  return new Proxy(() => {}, {
    get(_target, prop) {
      if (typeof prop !== "string" || prop === "then") return undefined;
      return createLazyDefaultClient([...parts, prop]);
    },
    apply(_target, thisArg, args) {
      let procedure: any = getDefaultClient();
      for (const part of parts) procedure = procedure[part];
      return Reflect.apply(procedure, thisArg, args);
    },
  });
}

const lazyDefaultClient = createLazyDefaultClient() as APIClient;

function getDefaultClientProxy(): APIClient {
  return registeredClients.get(defaultClientId) ?? lazyDefaultClient;
}

type PackageAPIClient = APIClient & Record<string, APIClient>;

/** Default API procedures plus named clients registered with `initAPIClient`. */
export const client = new Proxy({} as PackageAPIClient, {
  get(_target, prop) {
    if (typeof prop !== "string") return undefined;
    if (prop === "default") return getDefaultClientProxy();

    const parts = keyParts(prop);
    const namedId = prop.length > 20
      ? clientNames.get(parts.name) === parts.id ? parts.id : undefined
      : clientNames.get(prop);
    if (namedId) return registeredClients.get(namedId);
    if (prop === "then") return undefined;
    return (getDefaultClientProxy() as any)[prop];
  },
  ownKeys() {
    return [...clientNames.keys()];
  },
  getOwnPropertyDescriptor(_target, prop) {
    if (typeof prop !== "string") return undefined;
    const id = clientNames.get(prop);
    if (!id) return undefined;
    return { configurable: true, enumerable: true, value: registeredClients.get(id) };
  },
});