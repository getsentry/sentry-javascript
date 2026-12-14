import { CanActivate, ExecutionContext, Injectable } from '@nestjs/common';

@Injectable()
export class ThrowingGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    throw new Error(`This is an exception in a guard with id ${context.switchToHttp().getRequest().params.id}`);
  }
}
