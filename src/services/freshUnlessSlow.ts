// freshUnlessSlow.ts - What to show when a saved copy exists and the network is being asked: the new
// answer when it comes quickly, else the saved copy, so a weak connection never keeps the viewer
// waiting through every timeout and retry. The request goes on either way (the caller saves it).
export async function freshUnlessSlow<T>(
  fresh: Promise<T>,
  saved: T | null | undefined,
  slowMs: number
): Promise<{ value: T; standIn: boolean }> {
  if (saved === null || saved === undefined) return { value: await fresh, standIn: false };
  let timer: ReturnType<typeof setTimeout> | undefined;
  const slow = new Promise<{ value: T; standIn: boolean }>(resolve => {
    timer = setTimeout(() => {
      fresh.catch(() => undefined); // nobody waits for it any more: a late failure is not an error
      resolve({ value: saved, standIn: true });
    }, slowMs);
  });
  try {
    return await Promise.race([fresh.then(value => ({ value, standIn: false })), slow]);
  } finally {
    clearTimeout(timer);
  }
}
