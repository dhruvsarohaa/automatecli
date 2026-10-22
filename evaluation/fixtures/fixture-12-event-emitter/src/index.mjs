export class EventEmitter {
  constructor() {
    this.events = {};
  }
  on(event, listener) {
    if (!this.events[event]) this.events[event] = [];
    this.events[event].push(listener);
  }
  off(event, listener) {
    if (!this.events[event]) return;
    const idx = this.events[event].indexOf(listener);
    if (idx !== -1) this.events[event].splice(idx, 1);
  }
  emit(event, ...args) {
    // BUG: iterates directly over mutable array, so if listener calls off(), next listener is skipped
    const listeners = this.events[event] || [];
    for (let i = 0; i < listeners.length; i++) {
      listeners[i](...args);
    }
  }
}
