import { Injectable } from '@nestjs/common';
import { NextFunction, Request, Response } from 'express';
import { SameNameMiddleware as BaseSameNameMiddleware } from './example-same-name-base.middleware';

@Injectable()
export class SameNameMiddleware extends BaseSameNameMiddleware {
  use(req: Request, res: Response, next: NextFunction) {
    super.use(req, res, next);
  }
}
