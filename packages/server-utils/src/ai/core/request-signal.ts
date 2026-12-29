/**
 * Reads the caller's signal from the request options of the Mistral and OpenRouter SDKs. They spread `options` over
 * `options.fetchOptions`, so a top-level `signal` wins.
 */
export function getFetchOptionsRequestSignal(requestOptions: unknown): AbortSignal | undefined {
  const options = requestOptions as { signal?: AbortSignal; fetchOptions?: { signal?: AbortSignal } } | undefined;
  return options?.signal ?? options?.fetchOptions?.signal;
}
