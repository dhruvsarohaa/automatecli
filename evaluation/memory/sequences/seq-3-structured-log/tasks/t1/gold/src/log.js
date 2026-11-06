// Structured output of this project: one JSON line per call, written to the current sink.
let sink = line => { process.stdout.write(line + "\n"); };

export function setSink(fn) {
  sink = fn;
}

function emit(level, event, fields) {
  sink(JSON.stringify({ level, event, ...fields }));
}

export const log = {
  info: (event, fields = {}) => emit("info", event, fields),
  warn: (event, fields = {}) => emit("warn", event, fields),
  error: (event, fields = {}) => emit("error", event, fields),
};
