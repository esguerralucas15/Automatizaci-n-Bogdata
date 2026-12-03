import { test } from "node:test";
import assert from "node:assert/strict";
import { momentoDelPaso, validarHoraDeclarada } from "../services/registrarAccion.js";
import { aFechaHora } from "../services/tiempo.js";
import { ErrorFlujo } from "../services/flujo.js";

const instante = aFechaHora("2026-10-25", "10:00");

test("hora declarada opcional: vacía devuelve null", () => {
  assert.equal(validarHoraDeclarada("", { instante }), null);
  assert.equal(validarHoraDeclarada(undefined, { instante }), null);
});

test("se interpreta en hora de Bogotá", () => {
  assert.equal(validarHoraDeclarada("2026-10-25T09:30", { instante }).toISOString(), "2026-10-25T14:30:00.000Z");
});

test("no se acepta una hora futura ni anterior al paso previo", () => {
  assert.throws(() => validarHoraDeclarada("2026-10-25T10:05", { instante }), (e) => e instanceof ErrorFlujo && /futura/.test(e.errores.horaDeclaradaBogdata));
  assert.throws(() => validarHoraDeclarada("2026-10-25T08:00", { instante, desde: aFechaHora("2026-10-25", "08:30") }), /Revisa/);
  // mismo minuto del paso previo: se acepta
  assert.ok(validarHoraDeclarada("2026-10-25T08:30", { instante, desde: new Date(aFechaHora("2026-10-25", "08:30").getTime() + 42_000) }));
  assert.throws(() => validarHoraDeclarada("ayer", { instante }), /Revisa/);
});

test("la hora del paso nuevo se compara con la hora de BOGDATA del paso anterior, no con la de registro", () => {
  const { aFechaHora: fh } = { aFechaHora };
  // Presupuesto firmó a las 11:00 en BOGDATA y lo anotó a las 12:00; el ordenador firmó a las 11:30
  const anterior = { horaDeclaradaBogdata: fh("2026-12-02", "11:00"), registradoEn: fh("2026-12-02", "12:00") };
  const instante = fh("2026-12-02", "12:30");
  const hora = validarHoraDeclarada("2026-12-02T11:30", { instante, desde: momentoDelPaso(anterior) });
  assert.equal(hora.getTime(), fh("2026-12-02", "11:30").getTime());
  // Antes de la firma real del paso anterior sigue sin poderse
  assert.throws(() => validarHoraDeclarada("2026-12-02T10:45", { instante, desde: momentoDelPaso(anterior) }), /Revisa/);
  // Sin hora de BOGDATA en el paso anterior, cuenta la de registro
  assert.equal(momentoDelPaso({ horaDeclaradaBogdata: null, registradoEn: fh("2026-12-02", "12:00") }).getTime(), fh("2026-12-02", "12:00").getTime());
});
