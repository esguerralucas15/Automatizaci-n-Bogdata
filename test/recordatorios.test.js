import { test } from "node:test";
import assert from "node:assert/strict";
import { enHorario, tocaRecordatorio, agruparPorRevisor } from "../services/recordatorios.js";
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

test("un solo recordatorio por revisor, con todos sus trámites que esperan al ordenador", () => {
  const t = (id, revisor, estado, desde, recordatorioEn = null) => ({ _id: id, revisor, estado, ultimoEventoEn: lunes(desde), recordatorioEn });
  const tramites = [
    t("TR-1", "gina@sed.gov.co", "WF_APROBADO_PRESUPUESTO", "08:00"),            // vencido
    t("TR-2", "gina@sed.gov.co", "LOTE_FIRMADO_PRESUPUESTO", "11:30"),           // aún no, pero va en la lista de Gina
    t("TR-3", "deisy@sed.gov.co", "WF_APROBADO_PRESUPUESTO", "11:00"),           // aún no: Deisy no recibe
    t("TR-4", "cristian@sed.gov.co", "WF_APROBADO", "07:00"),                    // no espera al ordenador
    t("TR-5", "deisy@sed.gov.co", "LOTE_FIRMADO_PRESUPUESTO", "07:00", lunes("11:00")), // ya se le recordó a las 11
  ];
  const grupos = agruparPorRevisor(tramites, lunes("12:00"), conf);
  assert.equal(grupos.length, 1);
  assert.equal(grupos[0].revisor, "gina@sed.gov.co");
  assert.deepEqual(grupos[0].tramites.map((x) => x._id), ["TR-1", "TR-2"]); // el más antiguo primero
  // A las 13:00 le toca a Deisy (TR-3 cumple 2 h y TR-5 su recordatorio de las 11): un correo con los dos
  const tarde = agruparPorRevisor(tramites.filter((x) => x.revisor !== "gina@sed.gov.co"), lunes("13:00"), conf);
  assert.deepEqual(tarde.map((g) => [g.revisor, g.tramites.map((x) => x._id)]), [["deisy@sed.gov.co", ["TR-5", "TR-3"]]]);
});

test("correo de recordatorio al revisor: una tabla con sus trámites", () => {
  const tramites = [
    { _id: "TR-2026-0007", wfActual: "423", lote: "1352", estado: "LOTE_FIRMADO_PRESUPUESTO", nombreOrdenador: "Laura Díaz", desdeTexto: "4 h" },
    { _id: "TR-2026-0009", wfActual: "501", lote: null, estado: "WF_APROBADO_PRESUPUESTO", nombreOrdenador: "Abel Matiz", desdeTexto: "2 h 10 min" },
  ];
  const { asunto, cuerpoHtml } = armarRecordatorio({ nombreRevisor: "Gina", tramites, cadaHoras: 2 });
  assert.equal(asunto, "[Bitácora de Pagos] Recordatorio: 2 trámites esperan la firma del ordenador del gasto");
  assert.match(cuerpoHtml, /TR-2026-0007/);
  assert.match(cuerpoHtml, /TR-2026-0009/);
  assert.match(cuerpoHtml, /Lote 1352/);
  assert.match(cuerpoHtml, /Abel Matiz/);
  assert.match(cuerpoHtml, /hora de la firma/);
  assert.match(cuerpoHtml, /cada 2 h/);
  assert.match(cuerpoHtml, /Ver mi bandeja/);
  assert.match(armarRecordatorio({ tramites: tramites.slice(0, 1), cadaHoras: 2 }).asunto, /1 trámite espera/);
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
