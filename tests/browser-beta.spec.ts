import { expect, test, type Page } from "@playwright/test";
import { readFile } from "node:fs/promises";

async function enterGuest(page: Page) {
  await page.goto("/");
  await expect(page).toHaveURL(/\/login$/);
  await page.getByRole("button", { name: "Entrar como invitado", exact: true }).click();
  await expect(page).toHaveURL("/");
  await page.goto("/diario");
  await expect(page.getByLabel("Tu nota", { exact: true })).toBeEnabled();
}

test("login primero, invitada explícita, guardado durable y recarga móvil", async ({ page }, info) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto("/");
  await expect(page).toHaveURL(/\/login$/);
  await expect(page.getByRole("button", { name: "Iniciar sesión", exact: true })).toBeVisible();
  await expect(page.getByRole("link", { name: "Crear cuenta", exact: true })).toBeVisible();
  await expect(page.getByRole("link", { name: "Recuperar contraseña", exact: true })).toBeVisible();
  await expect(page.getByLabel("Mantener sesión iniciada")).toBeVisible();
  await page.getByRole("button", { name: "Entrar como invitado", exact: true }).click();
  await page.goto("/diario");
  const note = "Nota sintética de prueba, sin datos personales.";
  await page.getByLabel("Tu nota", { exact: true }).fill(note);
  await expect(page.getByText("Borrador guardado en este dispositivo", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Conservar en Mi diario", exact: true }).click();
  await expect(page.getByLabel("Tu nota", { exact: true })).toHaveValue("");
  await page.reload();
  await expect(page.getByText(note, { exact: true })).toHaveCount(1);
  await page.screenshot({ path: info.outputPath("diario-375.png"), fullPage: true });
  await page.goto("/sobre");
  await expect(page.getByText("Esta beta no activa cobros ni suscripciones.", {exact: false})).toBeVisible();
  await expect(page.getByText(/USD 17/)).toHaveCount(0);
});

test("dos pestañas guardan notas distintas sin pisarlas ni duplicarlas", async ({ page, context }) => {
  await enterGuest(page);
  const second = await context.newPage();
  await second.goto("/diario");
  await expect(second.getByLabel("Tu nota", { exact: true })).toBeEnabled();
  const firstNote = "Nota sintética de la pestaña A.";
  const secondNote = "Nota sintética de la pestaña B.";
  await page.getByLabel("Tu nota", { exact: true }).fill(firstNote);
  await second.getByLabel("Tu nota", { exact: true }).fill(secondNote);
  await expect(second.getByText(/Otra pestaña cambió este borrador/)).toBeVisible();
  await Promise.all([
    page.getByRole("button", { name: "Conservar en Mi diario", exact: true }).click(),
    second.getByRole("button", { name: "Conservar en Mi diario", exact: true }).click(),
  ]);
  await expect(page.getByLabel("Tu nota", { exact: true })).toHaveValue("");
  await expect(second.getByLabel("Tu nota", { exact: true })).toHaveValue("");
  await Promise.all([page.reload(), second.reload()]);
  for (const tab of [page, second]) {
    await expect(tab.getByText(firstNote, { exact: true })).toHaveCount(1);
    await expect(tab.getByText(secondNote, { exact: true })).toHaveCount(1);
  }
  page.once("dialog", (dialog) => dialog.accept());
  await page.locator(".journal-entry").filter({hasText: firstNote}).getByRole("button", {name: /Borrar/}).click();
  await expect(second.getByText(firstNote, {exact: true})).toHaveCount(0);
  await second.getByLabel("Tu nota", {exact: true}).fill("Nota posterior al borrado.");
  await second.getByRole("button", {name: "Conservar en Mi diario", exact: true}).click();
  await expect(second.getByLabel("Tu nota", {exact: true})).toHaveValue("");
  await page.reload();
  await expect(page.getByText(firstNote, {exact: true})).toHaveCount(0);
  await expect(page.getByText(secondNote, {exact: true})).toHaveCount(1);
});

test("la invitada conserva una nota offline y la recupera tras reconectar", async ({page, context}) => {
  await enterGuest(page);
  await context.setOffline(true);
  const content = "Nota sintética conservada sin red.";
  await page.getByLabel("Tu nota", {exact: true}).fill(content);
  await expect(page.getByText("Borrador guardado en este dispositivo", {exact: true})).toBeVisible();
  await page.getByRole("button", {name: "Conservar en Mi diario", exact: true}).click();
  await expect(page.getByLabel("Tu nota", {exact: true})).toHaveValue("");
  await expect(page.getByText(content, {exact: true})).toHaveCount(1);
  await context.setOffline(false);
  await page.reload();
  await expect(page.getByText(content, {exact: true})).toHaveCount(1);
});

test("un fallo de persistencia mantiene el texto y permite descargarlo", async ({ page }) => {
  await enterGuest(page);
  const note = "Borrador sintético que debe conservarse al fallar.";
  await page.getByLabel("Tu nota", { exact: true }).fill(note);
  await page.evaluate(() => {
    const original = IDBDatabase.prototype.transaction;
    IDBDatabase.prototype.transaction = function (...args: Parameters<IDBDatabase["transaction"]>) {
      if (args[1] === "readwrite") throw new DOMException("Cuota sintética", "QuotaExceededError");
      return Reflect.apply(original, this, args);
    };
  });
  await page.getByRole("button", { name: "Conservar en Mi diario", exact: true }).click();
  await expect(page.getByText(/No pudimos conservar la nota/)).toBeVisible();
  await expect(page.getByLabel("Tu nota", { exact: true })).toHaveValue(note);
  expect(await page.evaluate(() => localStorage.getItem("enfoca-tu-ser:journal-draft:guest"))).toContain(note);
  const downloadPromise = page.waitForEvent("download");
  await page.getByRole("button", { name: "Descargar este borrador", exact: true }).click();
  const download = await downloadPromise;
  expect(await readFile((await download.path())!, "utf8")).toContain(note);
});

test("storage bloqueado no confirma guardado ni vacía el borrador", async ({ page, context }) => {
  await context.addInitScript(() => {
    Object.defineProperty(window, "localStorage", { configurable: true, get() { throw new DOMException("Bloqueo sintético", "SecurityError"); } });
    const original = IDBDatabase.prototype.transaction;
    IDBDatabase.prototype.transaction = function (...args: Parameters<IDBDatabase["transaction"]>) {
      if (args[1] === "readwrite") throw new DOMException("Bloqueo sintético", "SecurityError");
      return Reflect.apply(original, this, args);
    };
  });
  await enterGuest(page);
  const note = "Texto sintético con almacenamiento bloqueado.";
  await page.getByLabel("Tu nota", { exact: true }).fill(note);
  await expect(page.getByText(/El borrador solo está en pantalla/)).toBeVisible();
  await page.getByRole("button", { name: "Conservar en Mi diario", exact: true }).click();
  await expect(page.getByText(/No pudimos conservar la nota/)).toBeVisible();
  await expect(page.getByLabel("Tu nota", { exact: true })).toHaveValue(note);
});

test("diálogo de datos por teclado y vista estrecha de 320 píxeles", async ({ page }, info) => {
  await page.setViewportSize({ width: 320, height: 740 });
  await enterGuest(page);
  const open = page.getByRole("button", { name: "Mis datos y sesión", exact: true });
  await open.focus();
  await page.keyboard.press("Enter");
  const dialog = page.getByRole("dialog", { name: "Mis datos y sesión", exact: true });
  await expect(dialog).toBeVisible();
  for (let index = 0; index < 12; index += 1) {
    await page.keyboard.press("Tab");
    expect(await dialog.evaluate((element) => element.contains(document.activeElement))).toBe(true);
  }
  await page.screenshot({ path: info.outputPath("datos-320.png"), fullPage: true });
  await page.keyboard.press("Escape");
  await expect(dialog).not.toBeVisible();
  await expect(open).toBeFocused();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
});

test("Ajustes mantiene foco, admite Escape y devuelve el foco al botón", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await enterGuest(page);
  const open = page.getByRole("button", { name: "Ajustes", exact: true });
  await open.focus();
  await page.keyboard.press("Enter");
  const dialog = page.getByRole("dialog", { name: "El horario de tu ciudad", exact: true });
  await expect(dialog).toBeVisible();
  for (let index = 0; index < 10; index += 1) {
    await page.keyboard.press("Tab");
    expect(await dialog.evaluate((element) => element.contains(document.activeElement))).toBe(true);
  }
  await page.keyboard.press("Escape");
  await expect(dialog).not.toBeVisible();
  await expect(open).toBeFocused();
});

test("migra v1 sin retirar el origen y exporta 65 notas aunque la pantalla pagine", async ({ page, context }) => {
  await context.addInitScript(() => {
    const data = {
      version: 1, progress: [], practiceSessions: [],
      journalEntries: Array.from({ length: 65 }, (_, index) => ({
        id: `00000000-0000-4000-8000-${String(index + 1).padStart(12, "0")}`,
        title: `Nota heredada ${index + 1}`, content: `Texto sintético heredado ${index + 1}`,
        createdAt: "2026-11-17T12:00:00.000Z",
      })),
    };
    if (!localStorage.getItem("enfoca-tu-ser:v1")) localStorage.setItem("enfoca-tu-ser:v1", JSON.stringify(data));
  });
  await enterGuest(page);
  await expect(page.locator(".journal-entry")).toHaveCount(20);
  const before = await page.evaluate(() => localStorage.getItem("enfoca-tu-ser:v1"));
  const downloadPromise = page.waitForEvent("download");
  await page.getByRole("button", { name: "Descargar una copia de mi diario", exact: true }).click();
  const download = await downloadPromise;
  const exported = JSON.parse(await readFile((await download.path())!, "utf8")) as { data: { journalEntries: Array<{ id: string; content: string }> } };
  expect(exported.data.journalEntries).toHaveLength(65);
  expect(new Set(exported.data.journalEntries.map((entry) => entry.id)).size).toBe(65);
  expect(exported.data.journalEntries.some((entry) => entry.content === "Texto sintético heredado 65")).toBe(true);
  await page.reload();
  expect(await page.evaluate(() => localStorage.getItem("enfoca-tu-ser:v1"))).toBe(before);
  await expect(page.locator(".journal-entry")).toHaveCount(20);
});
