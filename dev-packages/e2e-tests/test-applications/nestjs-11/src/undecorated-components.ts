import type {
  CallHandler,
  CanActivate,
  ExecutionContext,
  NestInterceptor,
  NestMiddleware,
  PipeTransform,
} from '@nestjs/common';
import type { NextFunction, Request, Response } from 'express';

// None of these classes has `@Injectable()`.

export class UndecoratedGlobalGuard implements CanActivate {
  canActivate(_context: ExecutionContext): boolean {
    return true;
  }
}

export class UndecoratedGuard implements CanActivate {
  canActivate(_context: ExecutionContext): boolean {
    return true;
  }
}

export class UndecoratedPipe implements PipeTransform {
  transform(value: string): string {
    return value;
  }
}

export class UndecoratedInterceptor implements NestInterceptor {
  intercept(_context: ExecutionContext, next: CallHandler) {
    return next.handle();
  }
}

export class UndecoratedMiddleware implements NestMiddleware {
  use(_req: Request, _res: Response, next: NextFunction) {
    next();
  }
}
