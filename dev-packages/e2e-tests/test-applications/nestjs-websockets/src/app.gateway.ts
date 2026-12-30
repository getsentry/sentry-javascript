import { IntrinsicException, UseFilters } from '@nestjs/common';
import { SubscribeMessage, WebSocketGateway, WsException } from '@nestjs/websockets';
import * as Sentry from '@sentry/nestjs';
import { ExampleCatchAllFilter } from './example-catch-all.filter.js';

// A minifier renames classes, so the SDK must not depend on the name of `IntrinsicException`.
Object.defineProperty(IntrinsicException, 'name', { value: 'a' });

class ExpectedIntrinsicException extends IntrinsicException {}

@WebSocketGateway()
export class AppGateway {
  @SubscribeMessage('test-exception')
  handleTestException() {
    throw new Error('This is an exception in a WebSocket handler');
  }

  @UseFilters(ExampleCatchAllFilter)
  @SubscribeMessage('test-exception-catch-all-filter')
  handleTestExceptionCatchAllFilter() {
    throw new Error('This is an exception handled by a WebSocket catch-all filter');
  }

  @SubscribeMessage('test-ws-exception')
  handleWsException() {
    throw new WsException('Expected WebSocket exception');
  }

  @SubscribeMessage('test-intrinsic-exception')
  handleIntrinsicException() {
    throw new ExpectedIntrinsicException('Expected intrinsic exception');
  }

  @SubscribeMessage('test-manual-capture')
  handleManualCapture() {
    try {
      throw new Error('Manually captured WebSocket error');
    } catch (e) {
      Sentry.captureException(e);
    }
    return { event: 'capture-response', data: { success: true } };
  }
}

@WebSocketGateway({ namespace: '/events' })
export class EventsGateway {
  @SubscribeMessage('test-transaction')
  handleTestTransaction() {
    return { event: 'test-transaction-response', data: { success: true } };
  }

  @SubscribeMessage('test-transaction-error')
  handleTestTransactionError() {
    throw new Error('WebSocket handler failed');
  }
}
