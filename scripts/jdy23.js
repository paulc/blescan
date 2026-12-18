const JDY23_NOTIFY_UUID = "0xffe1::utf8";
const JDY23_WRITE_UUID = "0xffe1::utf8";
const BAUD = 115200;
const CHUNK_SIZE = 63;

const chunk = (s, n) => {
  const chunks = [];
  for (let i = 0; i < s.length; i += n) {
    chunks.push(s.slice(i, i + n));
  }
  return chunks;
};

// Connect to JDY23 BLE/Serial Bridge and connect STDIN/STDOUT
//
// `name`: device name (default JDY-23)
// `noResp`: use WriteNoResponse (significantly lower latency) with rate limiting
//
const jdy23 = async ({ name = "JDY23", noResp = false } = {}) => {
  // Get first matching instance from scanner
  const scanner = scan({ name });
  const dev = (await scanner.next()).value;

  // Close scanner
  scanner.close();

  // Connect to device & enumerate
  await dev.connect();
  await dev.enumerate();
  if (noResp) {
    console.log_err(">> CONNECTED [WriteNoResp]");
  } else {
    console.log_err(">> CONNECTED");
  }

  // Subscribe to notify characteristic
  const r = await dev.subscribe([JDY23_NOTIFY_UUID], true);
  console.log_err(">> SUBSCRIBED:", r);

  // Install notification handler
  const n = dev.on_notification((n) => {
    // console.log("NOTIFICATION >>", n);
    __print(n.value[0]);
  });

  let connected = true;
  const watch = (async () => {
    while (connected) {
      await __sleep(0.5);
      connected = await dev.is_connected();
    }
  })();

  while (true) {
    const line = await Promise.race([__readline_async(), watch.then(() => undefined)]);
    if (line === undefined || !connected) {
      if (!connected) console.log_err(">> DISCONNECTED");
      break;
    }
    for (const c of chunk(line + "\r\n", CHUNK_SIZE)) {
      if (!(await dev.is_connected())) { connected = false; break; }
      const r = await dev.write(JDY23_WRITE_UUID, c, noResp);
      if (r !== undefined) {
        console.log_err("!! BLE Error:", r);
      }
      if (noResp) {
        // Rate Limit
        await __sleep((c.length * 10 / BAUD) * 1.2);
      }
    }
  }

  if (noResp) {
    // Let events drain
    await __sleep(1);
  }
  await n.stop();
  await dev.disconnect();
  __exit(0);
};
