import { CanActivate, Injectable } from '@nestjs/common';

@Injectable()
export class RejectingGuard implements CanActivate {
  canActivate(): boolean {
    return false;
  }
}
