export class ExampleStatusError extends Error {
  constructor(
    message: string,
    readonly responseStatus: number,
  ) {
    super(message);
  }
}
