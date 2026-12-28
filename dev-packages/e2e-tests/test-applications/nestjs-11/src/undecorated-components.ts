import type {
  ArgumentsHost,
  CallHandler,
  CanActivate,
  ExceptionFilter,
  ExecutionContext,
  NestInterceptor,
  NestMiddleware,
  PipeTransform,
} from '@nestjs/common';
import type { NextFunction, Request, Response } from 'express';

// None of these classes has `@Injectable()` or `@Catch()`.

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

export class UndecoratedFilter implements ExceptionFilter {
  catch(_exception: unknown, host: ArgumentsHost): void {
    host.switchToHttp().getResponse<Response>().status(400).json({ message: 'Handled by undecorated filter!' });
  }
}
