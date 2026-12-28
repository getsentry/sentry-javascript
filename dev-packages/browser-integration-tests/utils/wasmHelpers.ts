/**
 * The WASM tests fail on WebKit.
 *
 * @returns `true` if we should skip the WASM test
 */
export function shouldSkipWASMTests(browser: string): boolean {
  return browser === 'webkit';
}
