export function createQueue(names) {
  const pending = [...names];
  return {
    size: () => pending.length,
    take: () => pending.shift() || undefined,
  };
}

function counter(queue) {
  return String(queue.size()).padStart(2, '0');
}

export function title(queue) {
  return counter(queue) + ' waiting';
}

export function badge(queue) {
  return String(queue.size()).padStart(2, '0') + ' pending';
}
