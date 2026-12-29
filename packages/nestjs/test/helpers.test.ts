import { HttpException, HttpStatus } from '@nestjs/common';
import { describe, expect, it } from 'vitest';
import { isExpectedError } from '../src/helpers';

describe('isExpectedError', () => {
  it('should return true for HttpException', () => {
    expect(isExpectedError(new HttpException('Bad Request', HttpStatus.BAD_REQUEST))).toBe(true);
  });

  it('should return true for RpcException-like objects', () => {
    const rpcLike = {
      getError: () => 'some error',
      initMessage: () => {},
    };
    expect(isExpectedError(rpcLike)).toBe(true);
  });

  it('should return true for a subclass of IntrinsicException by its class name', () => {
    class IntrinsicException extends Error {}
    class QuotaExceededException extends IntrinsicException {}

    expect(isExpectedError(new QuotaExceededException('Quota exceeded'))).toBe(true);
  });

  it('should return false for plain Error', () => {
    expect(isExpectedError(new Error('test'))).toBe(false);
  });

  it('should return false for object with status property', () => {
    expect(isExpectedError({ status: 502, message: 'Bad Gateway' })).toBe(false);
  });
});
