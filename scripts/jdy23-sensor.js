const JDY23_UUID = "0xffe1::utf8";

const log = (...args) => console.log_err(`[${new Date().toISOString()}]`, ...args);

// Reject if `p` hasn't settled after `t` seconds. This only stops us waiting:
// the underlying BLE operation is not cancelled.
const timeout = (p, t, what) =>
  Promise.race([p, __sleep(t).then(() => { throw new Error(`timeout: ${what}`); })]);

// Sleep against the wall clock. __sleep() is paused while the host is asleep,
// so sleep in short slices and re-check Date.now().
const sleepWall = async (secs) => {
  const end = Date.now() + secs * 1000;
  for (let left; (left = end - Date.now()) > 0; ) {
    await __sleep(Math.min(left / 1000, 5));
  }
};

// Wait (indefinitely) for a matching device. macOS drops the scan when the
// adapter power-cycles (e.g. host sleep) and nothing restarts it, so re-issue it
// every `rescan` seconds. One filtered scanner is kept throughout, because
// close() blocks while a next() is pending. The unfiltered scan({}) only exists
// to restart scanning: don't close it, as that would stop the shared scan.
const findDevice = async (name, rescan) => {
  const scanner = scan({ name });
  const next = scanner.next();
  let r;
  while (!(r = await Promise.race([next, __sleep(rescan)]))) {
    scan({}).next().catch(() => {});
  }
  await timeout(scanner.close(), 3, "scan close");
  if (r.done) throw new Error("scan ended");
  return r.value;
};

// One DATA -> reply -> OK exchange. Returns the reply, or throws.
const transact = async (dev, noResp) => {
  await timeout(dev.connect(), 10, "connect");
  log(">> CONNECTED");
  await timeout(dev.subscribe([JDY23_UUID]), 10, "subscribe");

  // The stream only opens on the first next(), so call it before the write
  const it = dev.notifications();
  let pending = it.next();
  pending.catch(() => {});             // may be abandoned if the write fails
  await timeout(dev.write(JDY23_UUID, "DATA\r\n", noResp), 5, "write DATA");

  let data = "";
  while (true) {
    const { value, done } = await timeout(pending, 5, "notify");
    if (done) throw new Error(`disconnected mid-reply, got ${JSON.stringify(data)}`);
    data += value.value.join("");
    if (data.includes("\r\n")) break;
    pending = it.next();
  }
  data = data.trim();
  log(">> RX:", data);

  // We already have the data, so a failed ack isn't a failed transaction
  try {
    await timeout(dev.write(JDY23_UUID, "OK\r\n", noResp), 5, "write OK");
  } catch (e) {
    log("!! ACK:", `${e}`);
  }
  return data;
};

// Never throws. The peer may already have dropped the link.
const cleanup = async (dev) => {
  try {
    if (await timeout(dev.isConnected(), 2, "isConnected")) {
      await timeout(dev.disconnect(), 4, "disconnect");
    }
    log(">> DISCONNECTED");
  } catch (e) {
    log("!! CLEANUP:", `${e}`);
  }
};

// `interval`: seconds between successful reads
// `retry`:    seconds to wait after a failure
// `rescan`:   seconds between scan restarts while waiting for the device
const jdy23 = async ({ name = "JDY23", interval = 300, retry = 5, rescan = 30, noResp = false } = {}) => {
  while (true) {
    let dev, ok = false;
    try {
      dev = await findDevice(name, rescan);   // fresh handle each cycle
      await transact(dev, noResp);
      ok = true;
    } catch (e) {
      log("!! ERROR:", `${e}`);
    }
    if (dev) await cleanup(dev);
    await sleepWall(ok ? interval : retry);
  }
};

