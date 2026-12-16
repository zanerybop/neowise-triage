const assert = require("node:assert/strict");
const { once } = require("node:events");
const { before, after, test } = require("node:test");
const { chromium } = require("playwright");

let browser, server;

before(async () => {
  ({ server } = await import("../server.mjs"));
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
});

after(async () => {
  await browser?.close();
  server?.close();
});

async function openForm(t) {
  const page = await browser.newPage();
  t.after(() => page.close());
  page.setDefaultTimeout(5000);
  await page.goto(`http://127.0.0.1:${server.address().port}/`);
  async function submit(text) {
    await page.getByLabel("Текст заявки").fill(text);
    await page.getByRole("button", { name: "Разобрать заявку" }).click();
  }
  return { page, submit };
}

test("a failed request leaves the manager the original text, not the last draft", async (t) => {
  const { page, submit } = await openForm(t);
  await submit("   ");
  await page.getByText(/Введите текст заявки/).waitFor();

  for (const tag of ["[timeout]", "[error]", "[bad-json]", "[bad-topic]", "[empty-draft]"]) {
    await submit("Когда доставка?");
    await page.getByText("Доставка", { exact: true }).waitFor();
    assert.match(await page.locator("#draft").innerText(), /Спасибо/);
    await submit(tag);
    await page.getByText(/Нужен ручной разбор/).waitFor();
    assert.equal(await page.locator("#message").inputValue(), tag);
    assert.equal(await page.locator("#topic").textContent(), "");
    assert.equal(await page.locator("#draft").textContent(), "");
  }

  await submit("Какая цена?");
  await page.getByText("Стоимость", { exact: true }).waitFor();
  await page.route("**/api/triage", (route) => route.abort());
  await submit("Текст при обрыве связи");
  await page.getByText(/Нужен ручной разбор/).waitFor();
  assert.equal(await page.locator("#draft").textContent(), "");
});

test("late success or failure cannot replace a newer draft", async (t) => {
  const { page, submit } = await openForm(t);
  // Control completion order without guessing network timings.
  await page.evaluate(() => {
    window.pending = [];
    window.fetch = () => new Promise((resolve, reject) => {
      window.pending.push({
        succeed: (draft) => resolve({
          ok: true, status: 200, json: async () => ({ status: "ready", topic: "other", draft }),
        }),
        fail: () => reject(new Error("network error")),
      });
    });
  });
  for (const action of ["succeed", "fail"]) {
    await submit("Первая");
    await submit("Вторая");
    await page.evaluate(() => window.pending.pop().succeed("Свежий ответ"));
    await page.getByText("Свежий ответ").waitFor();
    await page.evaluate((action) => window.pending.pop()[action]("Устаревший ответ"), action);
    assert.equal(await page.locator("#draft").innerText(), "Свежий ответ");
    assert.equal(await page.locator("#status").textContent(), "");
  }
});
