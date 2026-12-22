import type { Responses } from "./api/Responses";
import type { operations } from "./api/warera-openapi";
import type { ApiInputOverrides, ApiResponseOverrides } from "./api/endpoint-overrides";
import type { WarEraCustomEndpoints } from "./CustomEndpoints";

export type ProcedureKey = keyof operations;

type JsonContent<T> = T extends { content: { "application/json": infer C } }
  ? C
  : never;

export type PaginationOptions = {
  autoPaginate?: boolean;
  maxPages?: number;
  /**
   * Stop auto-pagination once the next cursor's date is older than this. It only takes effect on
   * lists sorted by a date; docs/AUTO_PAGINATION.md says which date each list uses.
   */
  cursorEnd?: Date;
};

/** Options for a single call, passed as the second argument. */
export type CallOptions = {
  /** Aborts the call. With `autoPaginate` it aborts the page that is loading and ends the iteration. */
  signal?: AbortSignal | undefined;
};

export type CustomEndpointDefinition<Input = never, Output = unknown> = {
  output: Output;
  input?: Input;
};

export type CustomEndpointMap = Record<string, CustomEndpointDefinition<any, any>>;

// Constrains by the map's own keys, because an interface has no index signature. A mapped type
// over a primitive is that primitive, so `object` has to rule those out.
type CustomEndpointShape<T> = object & { [K in keyof T]: CustomEndpointDefinition<any, any> };

type BaseInputFor<K extends ProcedureKey | keyof PackagedCustomEndpointDefinitions> = K extends ProcedureKey
  ? K extends keyof ApiInputOverrides
    ? ApiInputOverrides[K]
    : operations[K] extends {
        requestBody?: infer RB;
      }
    ? JsonContent<RB>
    : never
  : K extends keyof PackagedCustomEndpointDefinitions
  ? PackagedCustomEndpointDefinitions[K]["input"]
  : never;

// No input at all: `never` for a custom endpoint without `input`, `Record<string, never>` for an
// OpenAPI operation without a request body. Both are assignable to `{ cursor?: any }`, so the
// pagination checks below have to rule them out first.
type IsNoInput<T> = [T] extends [Record<string, never>] ? true : false;

// Auto-detect if endpoint supports pagination: check if input has "cursor" property
type IsPaginatedResponse<K extends ProcedureKey | keyof PackagedCustomEndpointDefinitions> = IsNoInput<BaseInputFor<K>> extends true
  ? false
  : BaseInputFor<K> extends { cursor?: any } ? true : false;

type ExtractItems<T> = T extends { items: infer I }
  ? I extends Array<infer Item>
    ? Item
    : never
  : never;

// `K extends unknown` handles each key of a union on its own.
export type InputFor<K extends ProcedureKey | keyof PackagedCustomEndpointDefinitions> = K extends unknown
  ? IsPaginatedResponse<K> extends true
    ? BaseInputFor<K> & Partial<PaginationOptions>
    : BaseInputFor<K>
  : never;

type ResponseFromOpenApi<K extends ProcedureKey> = operations[K] extends {
  responses: { 200: infer R };
}
  ? JsonContent<R> extends never
    ? unknown
    : JsonContent<R>
  : unknown;

export type ResponseFor<K extends ProcedureKey | keyof PackagedCustomEndpointDefinitions> = K extends ProcedureKey
  ? K extends keyof ApiResponseOverrides
    ? ApiResponseOverrides[K]
    : K extends keyof Responses
    ? Responses[K]
    : ResponseFromOpenApi<K>
  : K extends keyof PackagedCustomEndpointDefinitions
  ? PackagedCustomEndpointDefinitions[K]["output"]
  : never;

export type PageResultFromOutput<TOutput> = {
  items: ExtractItems<TOutput>[];
  cursor: string;
};

/** One auto-paginated page of a documented procedure or of a packaged custom one. */
export type PageResult<K extends ProcedureKey | keyof PackagedCustomEndpointDefinitions> = {
  items: ExtractItems<ResponseFor<K>>[];
  cursor: string;
};

export type TrpcProcedure<K extends ProcedureKey> = {
  key: K;
};

type Split<S extends string, D extends string> = S extends `${infer A}${D}${infer B}`
  ? [A, ...Split<B, D>]
  : [S];

type UnionToIntersection<U> = (
  U extends unknown ? (x: U) => void : never
) extends (x: infer I) => void
  ? I
  : never;

type MergeDeep<T> = { [K in keyof T]: T[K] };

// Helper type to check if a type is exactly `never`
type IsNever<T> = [T] extends [never] ? true : false;

// Helper type to check if all properties in a type are optional.
// `{}` is assignable to T exactly when T has no required property. The previous
// form, `Required<T> extends T`, is true for every object type, which made every
// procedure input optional.
type AllPropertiesOptional<T> = {} extends T ? true : false;

type EndpointDefinition<RawInput, Output> = {
  input: RawInput;
  output: Output;
};

type BuiltInEndpointDefinitions = {
  [K in ProcedureKey]: EndpointDefinition<BaseInputFor<K>, ResponseFor<K>>;
};

type NormalizeCustomEndpointMap<TCustom extends CustomEndpointShape<TCustom>> = {
  [K in keyof TCustom & string]: NonNullable<TCustom[K]> extends {
    output: infer Output;
    input: infer Input;
  }
    ? EndpointDefinition<Input, Output>
    : NonNullable<TCustom[K]> extends { output: infer Output }
    ? "input" extends keyof NonNullable<TCustom[K]>
      // An optional `input` key, as in `CustomEndpointDefinition`.
      ? EndpointDefinition<Exclude<NonNullable<TCustom[K]>["input"], undefined>, Output>
      : EndpointDefinition<never, Output>
    : never;
};

// A procedure without input is not paginated. Without the guard a `never` input makes the
// distributive conditional yield `never`, which the `extends true` checks below read as true, and
// `Record<string, never>` matches `{ cursor?: any }` outright. Every no-input procedure then got
// the auto-pagination overload too, and `ReturnType` picked that one.
type IsPaginatedInput<RawInput> = IsNoInput<RawInput> extends true
  ? false
  : RawInput extends { cursor?: any } ? true : false;

// On a procedure without a cursor `autoPaginate: true` is ruled out by name. An excess-property
// check alone only catches an object literal: an input held in a variable went through, and the
// client then returned an iterator where the types promised a Promise. The other options are
// harmless there: the client strips them from the input of every regular call.
type NoPaginationOptions = { autoPaginate?: false };

type InputForDefinition<RawInput> = IsPaginatedInput<RawInput> extends true
  ? RawInput & Partial<PaginationOptions>
  : RawInput & NoPaginationOptions;

type HasRequiredInputForDefinition<RawInput> = IsNever<RawInput> extends true
  ? false
  : AllPropertiesOptional<RawInput> extends true
  ? false
  : true;

type ProcedureFunctionFromDefinition<
  Def extends EndpointDefinition<any, any>
> = HasRequiredInputForDefinition<Def["input"]> extends true
  ? IsPaginatedInput<Def["input"]> extends true
    ? {
        (
          input: InputForDefinition<Def["input"]> & {
            autoPaginate?: false | undefined;
          },
          options?: CallOptions
        ): Promise<Def["output"]>;
        (
          input: InputForDefinition<Def["input"]> & { autoPaginate: true },
          options?: CallOptions
        ): AsyncIterableIterator<PageResultFromOutput<Def["output"]>>;
      }
    : (input: InputForDefinition<Def["input"]>, options?: CallOptions) => Promise<Def["output"]>
  : IsPaginatedInput<Def["input"]> extends true
  ? {
      (
        input?: InputForDefinition<Def["input"]> & {
          autoPaginate?: false | undefined;
        },
        options?: CallOptions
      ): Promise<Def["output"]>;
      (
        input?: InputForDefinition<Def["input"]> & { autoPaginate: true },
        options?: CallOptions
      ): AsyncIterableIterator<PageResultFromOutput<Def["output"]>>;
    }
  : (input?: InputForDefinition<Def["input"]>, options?: CallOptions) => Promise<Def["output"]>;

type BuildPath<
  Parts extends string[],
  K extends string,
  Definitions extends Record<string, EndpointDefinition<any, any>>
> = Parts extends [
  infer H extends string,
  ...infer R extends string[]
]
  ? R["length"] extends 0
    ? { [P in H]: ProcedureFunctionFromDefinition<Definitions[K]> }
    : { [P in H]: BuildPath<R, K, Definitions> }
  : never;

type TreeFromDefinitions<
  Definitions extends Record<string, EndpointDefinition<any, any>>,
  Keys extends keyof Definitions & string = keyof Definitions & string
> = UnionToIntersection<
  Keys extends string
    ? BuildPath<Split<Extract<Keys, string>, ".">, Keys, Definitions>
    : never
>;

type PackagedCustomEndpointDefinitions = NormalizeCustomEndpointMap<WarEraCustomEndpoints>;

type DefaultEndpointDefinitions =
  BuiltInEndpointDefinitions & PackagedCustomEndpointDefinitions;

type DefaultClientTree = MergeDeep<TreeFromDefinitions<DefaultEndpointDefinitions>>;

export type APIClientWithCustomEndpoints<TCustom extends CustomEndpointShape<TCustom>> =
  MergeDeep<
    TreeFromDefinitions<
      DefaultEndpointDefinitions & NormalizeCustomEndpointMap<TCustom>
    >
  > & {
    _ce: <TAdditional extends CustomEndpointShape<TAdditional> = CustomEndpointMap>() => APIClientWithCustomEndpoints<
      TCustom & TAdditional
    >;
  };

export type APIClient = DefaultClientTree & {
  _ce: <TCustom extends CustomEndpointShape<TCustom> = CustomEndpointMap>() => APIClientWithCustomEndpoints<TCustom>;
};
