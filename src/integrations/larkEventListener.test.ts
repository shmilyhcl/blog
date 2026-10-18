import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  getLarkEventListenerStatus,
  startLarkEventListener,
  stopLarkEventListener,
  larkEventEmitter,
} from './larkEventListener';

describe('larkEventListener', () => {
  beforeEach(() => {
    stopLarkEventListener();
  });

  afterEach(() => {
    stopLarkEventListener();
  });

  it('reports initial status when stopped', () => {
    const status = getLarkEventListenerStatus();
    expect(status.running).toBe(false);
    expect(status.ready).toBe(false);
    expect(status.pid).toBeNull();
    expect(status.eventCount).toBe(0);
  });

  it('gracefully handles stop when already stopped', () => {
    const res = stopLarkEventListener();
    expect(res.stopped).toBe(true);
    expect(res.message).toContain('未运行');
  });

  it('emits events through larkEventEmitter', () => {
    let received: any = null;
    const listener = (event: any) => {
      received = event;
    };
    larkEventEmitter.on('task_event', listener);

    larkEventEmitter.emit('task_event', {
      event_id: 'test_evt_123',
      task_guid: 'guid_abc',
      event_types: ['task_create'],
    });

    expect(received).toBeDefined();
    expect(received.task_guid).toBe('guid_abc');
    expect(received.event_types).toContain('task_create');

    larkEventEmitter.off('task_event', listener);
  });
});
