// Recordatorio al revisor mientras sus trámites esperan la firma del ordenador del gasto.
// Va UN correo por revisor con la lista de todos sus trámites pendientes (no uno por trámite).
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

// Agrupa por revisor: a cada revisor con al menos un trámite al que le toca recordatorio le
// llega UN correo con TODOS sus trámites que esperan la firma del ordenador (sin datos de base).
// tramites: los que esperan al ordenador · Devuelve [{ revisor, tramites }]
export function agruparPorRevisor(tramites, instante, conf = RECORDATORIO) {
  const porRevisor = new Map();
  for (const t of tramites) {
    if (!ESPERAN_ORDENADOR.includes(t.estado)) continue;
    if (!porRevisor.has(t.revisor)) porRevisor.set(t.revisor, []);
    porRevisor.get(t.revisor).push(t);
  }
  return [...porRevisor.entries()]
    .filter(([, lista]) => lista.some((t) => tocaRecordatorio(t, instante, conf)))
    .map(([revisor, lista]) => ({ revisor, tramites: lista.sort((a, b) => new Date(a.ultimoEventoEn) - new Date(b.ultimoEventoEn)) }));
}

// Envía los recordatorios que tocan. Devuelve cuántos correos dejó en cola.
let ocupado = false;
export async function enviarRecordatorios(instante = ahora(), conf = RECORDATORIO) {
  if (!enHorario(instante, conf) || ocupado) return 0;
  ocupado = true;
  try {
    const esperando = await Tramite.find({ estado: { $in: ESPERAN_ORDENADOR } }).lean();
    const grupos = agruparPorRevisor(esperando, instante, conf);
    if (!grupos.length) return 0;

    const correos = [...new Set(grupos.flatMap((g) => [g.revisor, ...g.tramites.map((t) => t.ordenador)]))];
    const personas = await Usuario.find({ _id: { $in: correos } }, { nombre: 1, activo: 1 }).lean();
    const nombre = (c) => personas.find((p) => p._id === c)?.nombre;
    const admins = (await Usuario.find({ rol: { $in: rolesCon("admin") }, activo: true }, { _id: 1 }).lean()).map((u) => u._id);

    let n = 0;
    for (const { revisor, tramites } of grupos) {
      // Se marcan todos sus trámites pendientes con esta hora: el siguiente correo a este
      // revisor sale dentro de cadaHoras (no uno por cada trámite que se va venciendo).
      // Solo los que siguen esperando al ordenador (si alguno avanzó entre tanto, no cuenta)
      const marcados = await Tramite.updateMany(
        { _id: { $in: tramites.map((t) => t._id) }, estado: { $in: ESPERAN_ORDENADOR } },
        { $set: { recordatorioEn: instante }, $inc: { recordatorios: 1 } },
        { timestamps: false }
      );
      if (!marcados.modifiedCount) continue;

      // Si quien creó los trámites ya no está activo, va a la administración para que los reasigne
      const activo = personas.some((p) => p._id === revisor && p.activo);
      const para = activo ? [revisor] : admins;
      if (!para.length) continue;

      const { asunto, cuerpoHtml } = armarRecordatorio({
        nombreRevisor: activo ? nombre(revisor) : "",
        tramites: tramites.map((t) => ({
          ...t,
          nombreOrdenador: nombre(t.ordenador),
          desdeTexto: duracionTexto((instante.getTime() - new Date(t.ultimoEventoEn).getTime()) / 60_000),
        })),
        cadaHoras: conf.cadaHoras,
      });
      const notificacion = await Notificacion.create({ tipo: "recordatorio", tramite: null, para, cc: [], asunto, cuerpoHtml });
      n++;
      if (correoActivo()) {
        await despachar(notificacion._id).catch((err) => console.error(`Recordatorio a ${revisor}:`, err.message));
      }
    }
    return n;
  } finally {
    ocupado = false;
  }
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
