import assert from "node:assert/strict";
import { once } from "node:events";
import { after, before, test } from "node:test";
import { server } from "./server.mjs";

before(async () => {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
});
after(() => server.close());

async function post(body) {
  const response = await fetch(`http://127.0.0.1:${server.address().port}/api/triage`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body,
  });
  return { code: response.status, body: await response.json() };
}

test("invalid inputs are rejected rather than sent for review", async () => {
  const invalid = [
    "", "{", "null", "[]", "{}", '"text"', '{"text":null}', '{"text":false}',
    '{"text":1}', '{"text":[]}', '{"text":{}}', '{"text":""}',
    JSON.stringify({ text: " \t\n\u00a0 " }),
  ];
  for (const body of invalid) {
    assert.deepEqual(await post(body), { code: 400, body: { status: "invalid_input" } }, body);
  }
});

for (const [text, topic] of [[" Когда доставка? ", "delivery"], ["Цена?", "pricing"], ["Здравствуйте", "other"]]) {
  test(`valid input returns a verified draft: ${topic}`, async () => {
    assert.deepEqual(await post(JSON.stringify({ text })), {
      code: 200,
      body: { status: "ready", topic, draft: "Спасибо за обращение. Уточним детали заявки." },
    });
  });
}

for (const tag of ["[error]", "[bad-json]", "[bad-topic]", "[empty-draft]", "[timeout]"]) {
  test(`${tag} returns neither a topic nor a draft`, async () => {
    const start = performance.now();
    const response = await post(JSON.stringify({ text: `Цена? ${tag}` }));
    const elapsed = performance.now() - start;
    assert.deepEqual(response, {
      code: 200,
      body: { status: "manual_review", topic: null, draft: null },
    });
    if (tag === "[timeout]") {
      // Allow for HTTP and CI scheduling, but not the mock's full 1,200 ms delay.
      assert.ok(elapsed < 800, `Model timeout took ${elapsed} ms`);
    }
  });
}
