import { test } from "node:test";
import assert from "node:assert/strict";
import { enHorario, tocaRecordatorio } from "../services/recordatorios.js";
import { armarRecordatorio, armarCorreo } from "../services/correo/plantillas.js";
import { validarHoraDeclarada } from "../services/registrarAccion.js";
import { aFechaHora } from "../services/tiempo.js";

const conf = { activo: true, cadaHoras: 2, soloHorarioLaboral: true, horaInicio: "07:00", horaFin: "18:00" };
// Lunes 23 de noviembre de 2026, hora de Bogotá
const lunes = (hora) => aFechaHora("2026-11-23", hora);

test("los recordatorios solo salen en horario laboral (lunes a viernes, 7:00 a 18:00)", () => {
  assert.equal(enHorario(lunes("06:59"), conf), false);
  assert.equal(enHorario(lunes("07:00"), conf), true);
  assert.equal(enHorario(lunes("17:59"), conf), true);
  assert.equal(enHorario(lunes("18:00"), conf), false);
  assert.equal(enHorario(aFechaHora("2026-11-28", "10:00"), conf), false); // sábado
  assert.equal(enHorario(aFechaHora("2026-11-28", "10:00"), { ...conf, soloHorarioLaboral: false }), true);
});

test("recordatorio cada 2 horas mientras se espera la firma del ordenador", () => {
  const t = { estado: "WF_APROBADO_PRESUPUESTO", ultimoEventoEn: lunes("08:00"), recordatorioEn: null };
  assert.equal(tocaRecordatorio(t, lunes("09:59"), conf), false);
  assert.equal(tocaRecordatorio(t, lunes("10:00"), conf), true);
  // Ya se envió a las 10: el siguiente a las 12
  const enviado = { ...t, recordatorioEn: lunes("10:00") };
  assert.equal(tocaRecordatorio(enviado, lunes("11:30"), conf), false);
  assert.equal(tocaRecordatorio(enviado, lunes("12:00"), conf), true);
  // Firma registrada: el trámite cambió de estado y se apaga
  assert.equal(tocaRecordatorio({ ...t, estado: "WF_APROBADO" }, lunes("15:00"), conf), false);
  assert.equal(tocaRecordatorio({ ...t, estado: "LOTE_FIRMADO_PRESUPUESTO" }, lunes("10:00"), conf), true);
  // Un recordatorio viejo de la firma del WF no frena el del lote: cuenta el último paso
  const lote = { estado: "LOTE_FIRMADO_PRESUPUESTO", ultimoEventoEn: lunes("13:00"), recordatorioEn: lunes("10:00") };
  assert.equal(tocaRecordatorio(lote, lunes("14:00"), conf), false);
  assert.equal(tocaRecordatorio(lote, lunes("15:00"), conf), true);
});

test("correo de recordatorio al revisor", () => {
  const tramite = { _id: "TR-2026-0007", wfActual: "423", lote: "1352", segmento: "1520", estado: "LOTE_FIRMADO_PRESUPUESTO", ordenador: "laura@sed.gov.co" };
  const { asunto, cuerpoHtml } = armarRecordatorio({ tramite, nombreOrdenador: "Laura Díaz", desdeTexto: "4 h", cadaHoras: 2 });
  assert.match(asunto, /TR-2026-0007 · WF 423 – Recordatorio: revisa si el ordenador del gasto ya firmó el lote/);
  assert.match(cuerpoHtml, /Laura Díaz/);
  assert.match(cuerpoHtml, /hora de la firma/);
  assert.match(cuerpoHtml, /cada 2 h/);
});

test("al registrar la firma del ordenador la hora de BOGDATA es obligatoria", () => {
  const instante = lunes("12:00");
  assert.throws(() => validarHoraDeclarada("", { instante, requerida: true }), (e) => /BOGDATA/.test(e.errores.horaDeclaradaBogdata));
  assert.equal(validarHoraDeclarada("", { instante }), null); // en los demás pasos sigue siendo opcional
  assert.equal(validarHoraDeclarada("2026-11-23T10:15", { instante, requerida: true }).getTime(), lunes("10:15").getTime());
});

test("al pasar a firma del ordenador, el revisor recibe su propio correo: le toca registrar la firma", () => {
  const tramite = { _id: "TR-2026-0011", wfActual: "123", lote: null, segmento: "87654", numRegistros: 1, estado: "WF_APROBADO_PRESUPUESTO", ordenador: "subsec@p.gov.co" };
  const evento = { accion: "APROBAR_WF_PRESUPUESTO", estadoNuevo: "WF_APROBADO_PRESUPUESTO", usuario: { nombre: "Director", correo: "dir@p.gov.co" }, datos: {} };
  const nombres = { "subsec@p.gov.co": "Subsecretario Institucional" };
  const rev = armarCorreo({ tramite, evento, horaTexto: "x", nombres, paraRevisor: true, cadaHoras: 2 });
  assert.match(rev.asunto, /Registra la firma del WF del ordenador del gasto cuando firme en BOGDATA/);
  assert.match(rev.cuerpoHtml, /te toca a ti/);
  assert.match(rev.cuerpoHtml, /Subsecretario Institucional/);
  assert.match(rev.cuerpoHtml, /cada 2 h/);
  // El del ordenador conserva su texto
  const ord = armarCorreo({ tramite, evento, horaTexto: "x", nombres });
  assert.match(ord.asunto, /Pendiente: Firma del WF – Ordenador del gasto \(en BOGDATA\)/);
  assert.doesNotMatch(ord.cuerpoHtml, /te toca a ti/);
  const lote = armarCorreo({ tramite: { ...tramite, estado: "LOTE_FIRMADO_PRESUPUESTO" }, evento: { ...evento, accion: "FIRMAR_LOTE_PRESUPUESTO", estadoNuevo: "LOTE_FIRMADO_PRESUPUESTO" }, horaTexto: "x", nombres, paraRevisor: true });
  assert.match(lote.asunto, /firma del lote del ordenador/);
});
