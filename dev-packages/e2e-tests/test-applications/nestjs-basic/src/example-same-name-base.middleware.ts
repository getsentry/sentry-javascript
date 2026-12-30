import { NestMiddleware } from '@nestjs/common';
import { NextFunction, Request, Response } from 'express';

// Edge case: the middleware in `example-same-name.middleware.ts` extends this class and has the same name, which is
// also what the subclass looks like that Nest generates for `.exclude()`. The SDK must not mistake one for the
// other: the request has to get one middleware span, from the subclass, and none from this class.
export class SameNameMiddleware implements NestMiddleware {
  use(_req: Request, _res: Response, next: NextFunction) {
    next();
  }
}
