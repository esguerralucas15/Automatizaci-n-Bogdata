import { test } from "node:test";
import assert from "node:assert/strict";
import { filtroPropio, puedeVer } from "../controllers/tramiteController.js";
import { puedeReemplazar, validarCambioSensible, CAMPO_DE_ROL } from "../services/usuarios.js";

const cristian = { correo: "caotero@sed.gov.co", rol: "revisor" };
const gina = { correo: "gvelasquez@sed.gov.co", rol: "revisor" };
const manuel = { correo: "magomez@sed.gov.co", rol: "admin_revisor" };
const tramiteDeGina = { revisor: gina.correo, director: "dir@sed.gov.co", ordenador: "sub@sed.gov.co" };

test("cada revisor ve solo sus trámites; la administración ve todos", () => {
  assert.deepEqual(filtroPropio(cristian), { revisor: cristian.correo });
  assert.deepEqual(filtroPropio({ correo: "dir@sed.gov.co", rol: "director" }), { director: "dir@sed.gov.co" });
  assert.deepEqual(filtroPropio({ correo: "sub@sed.gov.co", rol: "subsecretario" }), { ordenador: "sub@sed.gov.co" });
  assert.deepEqual(filtroPropio(manuel), {});
  assert.equal(puedeVer(tramiteDeGina, gina), true);
  assert.equal(puedeVer(tramiteDeGina, cristian), false);
  assert.equal(puedeVer(tramiteDeGina, { correo: "dir@sed.gov.co", rol: "director" }), true);
  assert.equal(puedeVer(tramiteDeGina, manuel), true);
});

test("los trámites de un revisor se reasignan a otro revisor (vacaciones, retiro)", () => {
  assert.equal(CAMPO_DE_ROL.revisor, "revisor");
  assert.equal(puedeReemplazar("revisor", gina), true);
  assert.equal(puedeReemplazar("revisor", manuel), true); // administración y revisor también sirve
  assert.equal(puedeReemplazar("revisor", { rol: "director" }), false);
  assert.equal(puedeReemplazar("director", { rol: "director" }), true);
  // No se desactiva a un revisor con trámites en curso sin reasignarlos antes
  const base = { actual: { _id: gina.correo, nombre: "Gina", rol: "revisor", activo: true }, autor: manuel, adminsActivos: 2 };
  assert.throws(() => validarCambioSensible({ ...base, rolNuevo: "revisor", activoNuevo: false, asignados: 3 }), /Reasígnalos/);
  assert.doesNotThrow(() => validarCambioSensible({ ...base, rolNuevo: "admin_revisor", activoNuevo: true, asignados: 3 }));
});
