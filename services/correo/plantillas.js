// Plantillas PROVISIONALES de los correos. Se reemplazan cuando el área entregue
// los formatos definitivos (asunto, cuerpo, destinatarios). Una sola función arma
// todos los correos a partir de la acción registrada, para que cambiar el formato
// sea tocar un solo archivo.
import { ACCIONES, ESTADOS, CAMPOS_SISTEMA, etiquetaAccion } from "../flujo.js";
import { URL_APP } from "../../config/config.js";

export const escapar = (t) =>
  String(t ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

const pesos = new Intl.NumberFormat("es-CO", { style: "currency", currency: "COP", minimumFractionDigits: 0, maximumFractionDigits: 2 });

// Asunto según el estado al que llegó el trámite
function titulo(accion, estadoNuevo) {
  if (accion === "RECHAZAR") return "WF rechazado: se debe reiniciar con un nuevo WF";
  if (accion === "RECHAZAR_LOTE") {
    return estadoNuevo === "LOTE_DEVUELTO" ? "Lote rechazado sin anulación: se debe generar un nuevo lote" : "Lote rechazado con anulación: se debe reiniciar con un nuevo WF";
  }
  if (accion === "ANULAR") return "Trámite anulado";
  if (estadoNuevo === "LIBERADO") return "Liberado para programación de pago";
  if (estadoNuevo === "LOTE_FIRMADO") return "Lote firmado por ambos responsables";
  return `Pendiente: ${ESTADOS[estadoNuevo].espera}`;
}

// Valor legible de un dato del evento, usando la definición del campo en flujo.js
export function valorLegible(campo, valor, nombres = {}) {
  if (valor === null || valor === undefined || valor === "") return "—";
  switch (campo?.tipo) {
    case "dinero": return pesos.format(valor);
    case "booleano": return valor ? "Sí" : "No";
    case "opcion": return campo.opciones[valor] ?? valor;
    case "lista": return [].concat(valor).join(", ");
    case "correo": return nombres[valor] ? `${nombres[valor]} (${valor})` : valor;
    default: return String(valor);
  }
}

// tramite: estado ya actualizado · evento: { accion, estadoNuevo, usuario, registradoEn, datos, observacion }
// horaTexto: hora del evento ya formateada en Bogotá · nombres: { correo: nombre }
// paraRevisor: aviso al revisor de que le toca registrar la firma del ordenador del gasto
export function armarCorreo({ tramite, evento, horaTexto, nombres = {}, paraRevisor = false, cadaHoras = null }) {
  const parte = evento.estadoNuevo === "LOTE_FIRMADO_PRESUPUESTO" ? "lote" : "WF";
  const tituloTexto = paraRevisor
    ? `Registra la firma del ${parte} del ordenador del gasto cuando firme en BOGDATA`
    : titulo(evento.accion, evento.estadoNuevo);
  const asunto = `[Bitácora de Pagos] ${tramite._id} · WF ${tramite.wfActual} – ${tituloTexto}`;
  const enlace = `${URL_APP}/tramites/${encodeURIComponent(tramite._id)}`;
  const campos = { ...CAMPOS_SISTEMA, ...(ACCIONES[evento.accion]?.campos ?? {}) };

  const filas = [
    ["Trámite", tramite._id],
    ["N.° de WF", tramite.wfActual],
    ["Lote", tramite.lote || "—"],
    ["N.° de plano", tramite.segmento || "—"],
    ["N.° de registros", tramite.numRegistros],
    ["Paso registrado", etiquetaAccion(evento.accion)],
    ["Registrado por", `${evento.usuario.nombre} (${evento.usuario.correo})`],
    ["Fecha y hora de registro", horaTexto],
    ...Object.entries(evento.datos ?? {})
      .filter(([k]) => !["wf", "segmento", "valorTotal", "numRegistros", "lote"].includes(k))
      .map(([k, v]) => [campos[k]?.etiqueta ?? k, valorLegible(campos[k], v, nombres)]),
    ...(evento.observacion ? [["Observación", evento.observacion]] : []),
  ];

  const estado = ESTADOS[evento.estadoNuevo];
  const siguiente = estado?.espera;
  const ordenador = nombres[tramite.ordenador] ?? tramite.ordenador;
  const textoSiguiente = paraRevisor
    ? `El ${parte} quedó firmado por Presupuesto y ahora espera la firma de <strong>${escapar(ordenador)}</strong> (ordenador del gasto) en BOGDATA. El ordenador no entra a la bitácora: <strong>te toca a ti</strong> revisar en BOGDATA cuándo firma y registrar aquí la hora de la firma.${cadaHoras ? ` Mientras no la registres, te llegará un recordatorio cada ${escapar(cadaHoras)} h en horario laboral.` : ""}`
    : !siguiente
    ? ""
    : estado.esperaA === "ordenador"
      ? `Siguiente paso: <strong>${escapar(siguiente)}</strong>. El ordenador del gasto solo firma en BOGDATA, no necesita entrar a la bitácora: el equipo revisor registra la hora de la firma.`
      : `Siguiente paso: <strong>${escapar(siguiente)}</strong>. Después de hacerlo en BOGDATA, regístralo en la bitácora.`;
  return { asunto, cuerpoHtml: envoltura({ titulo: tituloTexto, filas, texto: textoSiguiente, enlace, ...(paraRevisor ? { boton: "Ver el trámite" } : {}) }) };
}

// Recordatorio al revisor: revisar en BOGDATA si el ordenador del gasto ya firmó
// tramite: con estado en espera del ordenador · nombreOrdenador · desdeTexto: "3 h" · cadaHoras
export function armarRecordatorio({ tramite, nombreOrdenador, desdeTexto, cadaHoras }) {
  const parte = tramite.estado === "LOTE_FIRMADO_PRESUPUESTO" ? "el lote" : "el WF";
  const tituloTexto = `Recordatorio: revisa si el ordenador del gasto ya firmó ${parte}`;
  const asunto = `[Bitácora de Pagos] ${tramite._id} · WF ${tramite.wfActual} – ${tituloTexto}`;
  const enlace = `${URL_APP}/tramites/${encodeURIComponent(tramite._id)}`;
  const filas = [
    ["Trámite", tramite._id],
    ["N.° de WF", tramite.wfActual],
    ["Lote", tramite.lote || "—"],
    ["N.° de plano", tramite.segmento || "—"],
    ["Ordenador del gasto", nombreOrdenador || tramite.ordenador],
    ["Esperando su firma desde hace", desdeTexto],
  ];
  const texto = `Revisa en BOGDATA si ya firmó. Si ya lo hizo, registra en la bitácora la <strong>hora de la firma</strong> que aparece en BOGDATA. Este recordatorio se repite cada ${escapar(cadaHoras)} h en horario laboral hasta que la firma quede registrada.`;
  return { asunto, cuerpoHtml: envoltura({ titulo: tituloTexto, filas, texto, enlace, boton: "Registrar la firma" }) };
}

// Marco común de los correos
function envoltura({ titulo: tituloTexto, filas, texto, enlace, boton = "Ver el trámite" }) {
  return `<!doctype html><html lang="es"><body style="margin:0;background:#e2e2e2;font-family:Arial,sans-serif;color:#000">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="padding:24px 12px"><tr><td align="center">
<table role="presentation" width="600" cellpadding="0" cellspacing="0" style="max-width:600px;background:#fff;border-radius:16px;overflow:hidden">
<tr><td style="background:#bb2d33;color:#fff;padding:18px 24px;font-size:20px;font-weight:bold">Bitácora de Trámites de Pago</td></tr>
<tr><td style="padding:24px">
<p style="margin:0 0 16px;font-size:18px;font-weight:bold">${escapar(tituloTexto)}</p>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="font-size:14px;border-collapse:collapse">
${filas.map(([k, v]) => `<tr><td style="padding:6px 8px;border-bottom:1px solid #e2e2e2;color:#6b6b6b;width:42%">${escapar(k)}</td><td style="padding:6px 8px;border-bottom:1px solid #e2e2e2">${escapar(v)}</td></tr>`).join("\n")}
</table>
${texto ? `<p style="margin:20px 0 0;font-size:14px">${texto}</p>` : ""}
<p style="margin:24px 0 0;text-align:center"><a href="${escapar(enlace)}" style="display:inline-block;background:#bb2d33;color:#fff;text-decoration:none;font-weight:bold;padding:12px 28px;border-radius:999px">${escapar(boton)}</a></p>
</td></tr>
<tr><td style="padding:12px 24px;font-size:12px;color:#6b6b6b;background:#fafafa">Correo automático de la Bitácora de Trámites de Pago. No respondas a este mensaje.</td></tr>
</table></td></tr></table></body></html>`;
}
