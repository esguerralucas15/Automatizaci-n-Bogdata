// Registra un paso del trámite: en UNA transacción actualiza el trámite,
// inserta el evento en la bitácora y deja el correo en cola (outbox).
// Si cualquier parte falla, no queda nada a medias.
import mongoose from "mongoose";
import Tramite from "../models/Tramite.js";
import Usuario from "../models/Usuario.js";
import { rolesCon } from "../models/roles.js";
import Notificacion from "../models/Notificacion.js";
import Contador from "../models/Contador.js";
import Configuracion from "../models/Configuracion.js";
import Evento from "../models/Evento.js";
import { ACCIONES, ESTADOS, aplicarAccion, ErrorFlujo } from "./flujo.js";
import { insertarEvento } from "./bitacora.js";
import { resolverDestinatarios } from "./destinatarios.js";
import { copiasPara, apoyosDelOrdenador, sinRevisoresAjenos } from "./copias.js";
import { RECORDATORIO } from "../config/config.js";
import { armarCorreo } from "./correo/plantillas.js";
import { ahora, aFechaHora, partesBogota, fechaLegible, horaLegible } from "./tiempo.js";

const FINALES = ["LIBERADO", "ANULADO"];

// "2026-10-25T09:30" (campo datetime-local, hora de Bogotá) -> Date
// Opcional, salvo cuando el revisor registra la firma de otra persona (requerida).
// No puede ser futura ni anterior al último paso del trámite.
export function validarHoraDeclarada(texto, { instante, desde = null, requerida = false }) {
  const t = String(texto ?? "").trim();
  if (!t) {
    if (requerida) {
      throw new ErrorFlujo("Revisa los datos marcados", { horaDeclaradaBogdata: "Escribe la fecha y hora de la firma que aparece en BOGDATA" });
    }
    return null;
  }
  const m = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})$/.exec(t);
  if (!m) throw new ErrorFlujo("Revisa los datos marcados", { horaDeclaradaBogdata: "Fecha y hora no válidas" });
  const fecha = aFechaHora(m[1], m[2]);
  // Se compara por minuto: el formulario no envía segundos
  if (fecha.getTime() > instante.getTime() + 60_000) {
    throw new ErrorFlujo("Revisa los datos marcados", { horaDeclaradaBogdata: "No puede ser una hora futura" });
  }
  if (desde && fecha.getTime() < Math.floor(new Date(desde).getTime() / 60_000) * 60_000) {
    throw new ErrorFlujo("Revisa los datos marcados", {
      horaDeclaradaBogdata: `No puede ser anterior al paso previo del trámite (${horaTexto(desde)})`,
    });
  }
  return fecha;
}

export const horaTexto = (instante) => {
  const p = partesBogota(new Date(instante));
  return `${fechaLegible(p.fecha)}, ${horaLegible(p.hora)}`;
};

// Momento real del último paso del trámite: la hora de BOGDATA si se dio, si no la de registro.
// La hora que se declara en el paso nuevo se compara con esta (no con la de registro: el paso
// anterior pudo anotarse en la bitácora después de que el siguiente ya ocurrió en BOGDATA).
export const momentoDelPaso = (evento) => (evento ? evento.horaDeclaradaBogdata ?? evento.registradoEn : null);

async function ultimoMomento(tramiteId, session) {
  const ultimo = await Evento.findOne(
    { tramite: tramiteId, accion: { $in: Object.keys(ACCIONES) } },
    { horaDeclaradaBogdata: 1, registradoEn: 1 }
  )
    .sort({ secuencia: -1 })
    .session(session)
    .lean();
  return momentoDelPaso(ultimo);
}

// Valida que los firmantes asignados existan, estén activos y tengan el rol correcto
async function validarAsignados(datos, session) {
  const [director, ordenador] = await Promise.all([
    Usuario.findOne({ _id: datos.director, activo: true }).session(session).lean(),
    Usuario.findOne({ _id: datos.ordenador, activo: true }).session(session).lean(),
  ]);
  const errores = {};
  if (director?.rol !== "director") errores.director = "Elige un responsable de presupuesto activo";
  if (ordenador?.rol !== "subsecretario") errores.ordenador = "Elige un ordenador del gasto activo";
  if (Object.keys(errores).length) throw new ErrorFlujo("Revisa los datos marcados", errores);
  return { ordenador };
}

// Un WF solo puede estar en un trámite activo a la vez
async function validarWfLibre(wf, session, excepto = null) {
  const otro = await Tramite.findOne({ wfActual: wf, estado: { $nin: FINALES }, _id: { $ne: excepto } })
    .session(session)
    .lean();
  if (otro) {
    throw new ErrorFlujo("Revisa los datos marcados", { wf: `El WF ${wf} ya está en el trámite ${otro._id}` });
  }
}

// Campos del trámite que cambian con cada acción
function cambiosDelTramite(accion, datos, tramite) {
  switch (accion) {
    case "REGISTRAR_LOTE":
      // Si había un lote (rechazado sin anulación), queda en el historial
      return {
        lote: datos.lote,
        documentosContables: datos.documentosContables ?? [],
        ...(tramite.lote ? { lotesAnteriores: [...(tramite.lotesAnteriores ?? []), tramite.lote] } : {}),
      };
    case "REGISTRAR_LIBERACION":
      return { avisoEmbargos: datos.avisoEmbargos };
    case "REINICIAR":
      // Rechazado: BOGDATA exige un nuevo cargue (nuevo WF) y un nuevo lote
      return {
        wfActual: datos.wf,
        wfAnteriores: [...tramite.wfAnteriores, tramite.wfActual],
        lote: null,
        ...(tramite.lote ? { lotesAnteriores: [...(tramite.lotesAnteriores ?? []), tramite.lote] } : {}),
        documentosContables: [],
        avisoEmbargos: null,
      };
    default:
      return {};
  }
}

// Devuelve { tramiteId, evento }
export async function registrarAccion({ tramiteId = null, accion, usuario, datos = {}, horaDeclarada, observacion = "", ip = "", agente = "" }) {
  const session = await mongoose.startSession();
  let resultado;
  try {
    await session.withTransaction(async () => {
      const tramite = tramiteId ? await Tramite.findById(tramiteId).session(session).lean() : null;
      if (tramiteId && !tramite) throw new ErrorFlujo("El trámite no existe");

      const r = aplicarAccion({ tramite, accion, usuario, datos });
      const instante = ahora();
      const porOtro = ACCIONES[accion].registraPorOtro;
      const desde = tramite ? (await ultimoMomento(tramite._id, session)) ?? tramite.ultimoEventoEn : null;
      const hora = validarHoraDeclarada(horaDeclarada, { instante, desde, requerida: Boolean(porOtro) });
      // Queda en la bitácora quién firmó en BOGDATA (el revisor solo lo registra)
      if (porOtro) r.datos.firmadoPor = tramite[porOtro];

      let id = tramite?._id;
      let subsecretariaNueva = "";
      if (accion === "REGISTRAR_WF") {
        const asignados = await validarAsignados(r.datos, session);
        subsecretariaNueva = asignados.ordenador.subsecretaria ?? "";
        await validarWfLibre(r.datos.wf, session);
        const anio = partesBogota(instante).fecha.slice(0, 4);
        const n = await Contador.siguiente(`tramites-${anio}`, session);
        id = `TR-${anio}-${String(n).padStart(4, "0")}`;
      }
      if (accion === "REGISTRAR_LOTE" && tramite.lote) {
        if (r.datos.lote === tramite.lote || (tramite.lotesAnteriores ?? []).includes(r.datos.lote)) {
          throw new ErrorFlujo("Revisa los datos marcados", { lote: `El nuevo lote debe ser distinto al rechazado (${tramite.lote})` });
        }
      }
      if (accion === "REINICIAR") {
        if (r.datos.wf === tramite.wfActual || tramite.wfAnteriores.includes(r.datos.wf)) {
          throw new ErrorFlujo("Revisa los datos marcados", { wf: "El reinicio necesita un WF nuevo" });
        }
        await validarWfLibre(r.datos.wf, session, tramite._id);
      }

      const evento = await insertarEvento(
        {
          tramite: id,
          accion,
          estadoAnterior: r.estadoAnterior,
          estadoNuevo: r.estadoNuevo,
          usuario,
          datos: r.datos,
          observacion: String(observacion ?? "").trim().slice(0, 1000),
          horaDeclaradaBogdata: hora,
          ip,
          agente: String(agente ?? "").slice(0, 300),
        },
        session
      );

      let actualizado;
      if (accion === "REGISTRAR_WF") {
        const [creado] = await Tramite.create(
          [{
            _id: id,
            wfActual: r.datos.wf,
            segmento: r.datos.segmento,
            numRegistros: r.datos.numRegistros,
            descripcion: r.datos.descripcion ?? "",
            estado: r.estadoNuevo,
            revisor: usuario.correo,
            director: r.datos.director,
            ordenador: r.datos.ordenador,
            subsecretaria: subsecretariaNueva,
            ultimoEventoEn: evento.registradoEn,
          }],
          { session }
        );
        actualizado = creado.toObject();
      } else {
        // Condicional: si otra persona registró este paso un instante antes, no coincide el estado
        actualizado = await Tramite.findOneAndUpdate(
          { _id: tramite._id, estado: r.estadoAnterior },
          { $set: { estado: r.estadoNuevo, ultimoEventoEn: evento.registradoEn, recordatorioEn: null, ...cambiosDelTramite(accion, r.datos, tramite) } },
          { new: true, session }
        ).lean();
        if (!actualizado) throw new ErrorFlujo("Este paso ya fue registrado por otra persona. Actualiza la página.");
      }

      // Correo en cola (outbox)
      const [admins, conf, personas] = await Promise.all([
        Usuario.find({ rol: { $in: rolesCon("admin") }, activo: true }, { _id: 1, rol: 1 }).session(session).lean(),
        Configuracion.actual(),
        Usuario.find({ _id: { $in: [actualizado.director, actualizado.ordenador, actualizado.revisor] } }, { nombre: 1, subsecretaria: 1 }).session(session).lean(),
      ]);
      // Trámites anteriores a este campo: se toma la subsecretaría del ordenador asignado
      const subsecretaria = actualizado.subsecretaria || personas.find((x) => x._id === actualizado.ordenador)?.subsecretaria || "";
      const copiasHoja = copiasPara(accion, conf.destinatariosCopia, { subsecretaria });
      const revisoresEnCopia = copiasHoja.length
        ? (await Usuario.find({ _id: { $in: copiasHoja }, rol: { $in: rolesCon("revisor") } }, { _id: 1 }).session(session).lean()).map((u) => u._id)
        : [];
      let { para, cc } = resolverDestinatarios(r.notificar, actualizado, {
        admins: admins.map((a) => a._id),
        adminRevisores: admins.filter((a) => a.rol === "admin_revisor").map((a) => a._id),
        copias: sinRevisoresAjenos(copiasHoja, revisoresEnCopia, actualizado.revisor),
        apoyos: apoyosDelOrdenador(conf.destinatariosCopia, { subsecretaria }),
        autor: usuario.correo,
      });
      // Las personas desactivadas no reciben correos (p. ej. un revisor que ya no está)
      const inactivos = new Set(
        (await Usuario.find({ _id: { $in: [...para, ...cc] }, activo: false }, { _id: 1 }).session(session).lean()).map((u) => u._id)
      );
      para = para.filter((c) => !inactivos.has(c));
      cc = cc.filter((c) => !inactivos.has(c));
      const nombres = Object.fromEntries(personas.map((p) => [p._id, p.nombre]));
      if (para.length || cc.length) {
        const { asunto, cuerpoHtml } = armarCorreo({ tramite: actualizado, evento, horaTexto: horaTexto(evento.registradoEn), nombres });
        await Notificacion.create(
          [{ evento: evento._id, tramite: id, para: para.length ? para : cc, cc: para.length ? cc : [], asunto, cuerpoHtml }],
          { session }
        );
      }

      // Pasa a esperar la firma del ordenador en BOGDATA: correo aparte al revisor del trámite,
      // que es quien debe registrarla (con su propio texto, no el del ordenador)
      if (ESTADOS[r.estadoNuevo]?.esperaA === "ordenador") {
        const revisor = await Usuario.findOne({ _id: actualizado.revisor, activo: true }, { _id: 1 }).session(session).lean();
        if (revisor && revisor._id !== usuario.correo) {
          const { asunto, cuerpoHtml } = armarCorreo({
            tramite: actualizado, evento, horaTexto: horaTexto(evento.registradoEn), nombres,
            paraRevisor: true, cadaHoras: RECORDATORIO.activo ? RECORDATORIO.cadaHoras : null,
          });
          await Notificacion.create([{ evento: evento._id, tramite: id, para: [revisor._id], cc: [], asunto, cuerpoHtml }], { session });
        }
      }

      resultado = { tramiteId: id, evento: evento.toObject() };
    });
  } finally {
    await session.endSession();
  }
  return resultado;
}
