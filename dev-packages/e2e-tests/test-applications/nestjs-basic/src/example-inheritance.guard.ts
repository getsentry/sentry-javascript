import { CanActivate, ExecutionContext, Injectable } from '@nestjs/common';

@Injectable()
export class ExampleParentGuard implements CanActivate {
  canActivate(_context: ExecutionContext): boolean {
    return true;
  }
}

@Injectable()
export class ExampleOverridingGuard extends ExampleParentGuard {
  override canActivate(context: ExecutionContext): boolean {
    return super.canActivate(context);
  }
}

@Injectable()
export class ExampleInheritingGuard extends ExampleParentGuard {}
