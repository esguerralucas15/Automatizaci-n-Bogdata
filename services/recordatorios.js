// Recordatorio al revisor mientras el trámite espera la firma del ordenador del gasto.
// El ordenador firma en BOGDATA sin entrar a la bitácora, así que el revisor debe revisar
// en BOGDATA si ya firmó y registrar la hora de la firma. Cada RECORDATORIO.cadaHoras
// (2 h por defecto), en horario laboral, le llega un correo hasta que la registre.
// Se cuenta desde el último paso o el último recordatorio; al registrar la firma el trámite
// cambia de estado y los recordatorios se apagan solos.
import Tramite from "../models/Tramite.js";
import Usuario from "../models/Usuario.js";
import Notificacion from "../models/Notificacion.js";
import { rolesCon } from "../models/roles.js";
import { ESPERAN_ORDENADOR } from "./flujo.js";
import { RECORDATORIO, correoActivo } from "../config/config.js";
import { armarRecordatorio } from "./correo/plantillas.js";
import { despachar } from "./correo/despachador.js";
import { ahora, partesBogota, minutosDe } from "./tiempo.js";
import { duracionTexto } from "./tiempos.js";

// ¿Se pueden enviar recordatorios a esta hora? (lunes a viernes, entre horaInicio y horaFin)
export function enHorario(instante, conf = RECORDATORIO) {
  if (!conf.soloHorarioLaboral) return true;
  const p = partesBogota(instante);
  return p.diaSemana <= 5 && p.minutos >= minutosDe(conf.horaInicio) && p.minutos < minutosDe(conf.horaFin);
}

// ¿Le toca recordatorio a este trámite? (sin base de datos)
export function tocaRecordatorio(tramite, instante, conf = RECORDATORIO) {
  if (!ESPERAN_ORDENADOR.includes(tramite.estado)) return false;
  const limite = instante.getTime() - conf.cadaHoras * 3_600_000;
  const ultimo = Math.max(
    new Date(tramite.ultimoEventoEn).getTime(),
    tramite.recordatorioEn ? new Date(tramite.recordatorioEn).getTime() : 0
  );
  return ultimo <= limite;
}

// Envía los recordatorios que tocan. Devuelve cuántos dejó en cola.
export async function enviarRecordatorios(instante = ahora(), conf = RECORDATORIO) {
  if (!enHorario(instante, conf)) return 0;
  const limite = new Date(instante.getTime() - conf.cadaHoras * 3_600_000);
  const candidatos = await Tramite.find({
    estado: { $in: ESPERAN_ORDENADOR },
    ultimoEventoEn: { $lte: limite },
    $or: [{ recordatorioEn: null }, { recordatorioEn: { $lte: limite } }],
  }).lean();

  let n = 0;
  for (const t of candidatos) {
    // Se marca primero y con condición: si el trámite avanzó o ya se envió, no se repite
    const marcado = await Tramite.findOneAndUpdate(
      { _id: t._id, estado: t.estado, ultimoEventoEn: t.ultimoEventoEn, recordatorioEn: t.recordatorioEn ?? null },
      { $set: { recordatorioEn: instante }, $inc: { recordatorios: 1 } },
      { new: true, timestamps: false }
    ).lean();
    if (!marcado) continue;

    const personas = await Usuario.find({ _id: { $in: [t.revisor, t.ordenador] } }, { nombre: 1, activo: 1 }).lean();
    const revisor = personas.find((p) => p._id === t.revisor && p.activo);
    // Si quien creó el trámite ya no está activo, el recordatorio va a todo el equipo revisor
    const para = revisor
      ? [revisor._id]
      : (await Usuario.find({ rol: { $in: rolesCon("revisor") }, activo: true }, { _id: 1 }).lean()).map((u) => u._id);
    if (!para.length) continue;

    const { asunto, cuerpoHtml } = armarRecordatorio({
      tramite: marcado,
      nombreOrdenador: personas.find((p) => p._id === t.ordenador)?.nombre,
      desdeTexto: duracionTexto((instante.getTime() - new Date(t.ultimoEventoEn).getTime()) / 60_000),
      cadaHoras: conf.cadaHoras,
    });
    const notificacion = await Notificacion.create({ tipo: "recordatorio", tramite: t._id, para, cc: [], asunto, cuerpoHtml });
    n++;
    if (correoActivo()) {
      await despachar(notificacion._id).catch((err) => console.error(`Recordatorio ${t._id}:`, err.message));
    }
  }
  return n;
}

let temporizador = null;
export function iniciarRecordatorios() {
  if (!RECORDATORIO.activo) {
    console.log("Recordatorios de firma del ordenador: desactivados (RECORDATORIO_ACTIVO=no)");
    return;
  }
  const horario = RECORDATORIO.soloHorarioLaboral ? `, lunes a viernes de ${RECORDATORIO.horaInicio} a ${RECORDATORIO.horaFin}` : "";
  console.log(`Recordatorios de firma del ordenador: cada ${RECORDATORIO.cadaHoras} h${horario}`);
  const ciclo = () => enviarRecordatorios().catch((err) => console.error("Recordatorios:", err.message));
  ciclo();
  temporizador = setInterval(ciclo, 60_000);
  temporizador.unref();
}
