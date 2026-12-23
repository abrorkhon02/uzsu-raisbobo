import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { watchPresses } from '../../site/chat/assets/press.js';
import { FakeDocument, type FakeElement } from '../helpers/fakeDom';

const dom = new FakeDocument();

type Listener = (event: Record<string, unknown>) => void;

function page() {
  const listeners = new Map<string, Listener>();
  watchPresses({ addEventListener: (type: string, listener: Listener) => listeners.set(type, listener) });
  return (type: string, target: FakeElement, extra: Record<string, unknown> = {}) =>
    listeners.get(type)?.({ target, pointerId: 1, isPrimary: true, button: 0, pointerType: 'touch', clientX: 50, clientY: 50, ...extra });
}

function node(tag: string, attrs: Record<string, string> = {}, parent?: FakeElement): FakeElement {
  const made = dom.createElement(tag);
  for (const [name, value] of Object.entries(attrs)) made.setAttribute(name, value);
  parent?.appendChild(made);
  return made;
}

const pressed = (element: FakeElement) => element.getAttribute('data-press');

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe('the press of a control', () => {
  it('keeps a 10 ms tap down until 120 ms from pointerdown', () => {
    const send = page();
    const button = node('button');
    send('pointerdown', button);
    vi.advanceTimersByTime(10);
    send('pointerup', button);
    vi.advanceTimersByTime(109);
    expect(pressed(button)).toBe('down');
    vi.advanceTimersByTime(1);
    expect(pressed(button)).toBe('up');
  });

  it('lifts a held control as soon as the finger leaves it, and is at rest 220 ms later', () => {
    const send = page();
    const button = node('button');
    send('pointerdown', button);
    vi.advanceTimersByTime(500);
    expect(pressed(button)).toBe('down');
    send('pointerup', button);
    vi.advanceTimersByTime(0);
    expect(pressed(button)).toBe('up');
    vi.advanceTimersByTime(219);
    expect(pressed(button)).toBe('up');
    vi.advanceTimersByTime(1);
    expect(pressed(button)).toBeNull();
  });

  it('drops the press at once when a finger travels more than 10 px', () => {
    const send = page();
    const button = node('button');
    send('pointerdown', button);
    send('pointermove', button, { clientY: 60 });
    expect(pressed(button)).toBe('down');
    send('pointermove', button, { clientY: 61 });
    expect(pressed(button)).toBeNull();
  });

  it('keeps the press while a mouse moves inside the control', () => {
    const send = page();
    const button = node('button');
    send('pointerdown', button, { pointerType: 'mouse' });
    send('pointermove', button, { pointerType: 'mouse', clientX: 90 });
    expect(pressed(button)).toBe('down');
  });

  it('drops the press at once when the browser takes the pointer to scroll', () => {
    const send = page();
    const button = node('button');
    send('pointerdown', button);
    send('pointercancel', button);
    expect(pressed(button)).toBeNull();
    vi.advanceTimersByTime(1000);
    expect(pressed(button)).toBeNull();
  });

  it('presses the control a tapped icon sits in, not the bubble around it', () => {
    const send = page();
    const bubble = node('div', { 'data-action': 'select' });
    const button = node('button', {}, bubble);
    const icon = node('svg', {}, button);
    send('pointerdown', icon);
    expect([pressed(button), pressed(bubble), pressed(icon)]).toEqual(['down', null, null]);
  });

  it('presses neither a disabled control nor the bubble around it', () => {
    const send = page();
    const bubble = node('div', { 'data-action': 'select' });
    const off = node('button', { disabled: '' }, bubble);
    const posted = node('button', { 'aria-disabled': 'true' }, bubble);
    send('pointerdown', off);
    send('pointerdown', posted);
    expect([pressed(off), pressed(posted), pressed(bubble)]).toEqual([null, null, null]);
  });

  it('ignores the right mouse button and a second finger', () => {
    const send = page();
    const first = node('button');
    const second = node('button');
    send('pointerdown', first, { pointerType: 'mouse', button: 2 });
    send('pointerdown', second, { pointerId: 2, isPrimary: false });
    expect([pressed(first), pressed(second)]).toEqual([null, null]);
  });

  it('starts again when a control is tapped while it is still lifting', () => {
    const send = page();
    const button = node('button');
    send('pointerdown', button);
    send('pointerup', button);
    vi.advanceTimersByTime(200);
    send('pointerdown', button);
    vi.advanceTimersByTime(300);
    expect(pressed(button)).toBe('down');
  });
});
