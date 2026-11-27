/**
 * Serializes asynchronous read-modify-write operations so consecutive edits,
 * rapid click appends, reorders, and deletes never overwrite each other.
 */
export class AsyncSerialQueue {
  private tail: Promise<unknown> = Promise.resolve();

  enqueue<T>(task: () => Promise<T>): Promise<T> {
    const run = this.tail.then(task, task);
    // Keep the chain alive even if an individual task rejects
    this.tail = run.then(
      () => undefined,
      () => undefined
    );
    return run;
  }
}

export const storageWriteQueue = new AsyncSerialQueue();
