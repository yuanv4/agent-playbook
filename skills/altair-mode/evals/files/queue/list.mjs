import { createQueue, title } from './queue.mjs';

const queue = createQueue(process.argv.slice(2));
console.log(title(queue));
while (queue.size()) console.log(queue.take());
