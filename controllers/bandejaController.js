import Tramite from "../models/Tramite.js";
import { tieneRol } from "../models/roles.js";
import { ESTADOS, ESPERAN_ORDENADOR, esResponsable } from "../services/flujo.js";
import { conEspera, esperaDe, filtroPropio } from "./tramiteController.js";

// Estados en los que puede actuar cada rol
const ESTADOS_POR_ROL = Object.entries(ESTADOS).reduce((acc, [estado, e]) => {
  const rol = { director: "director", ordenador: "subsecretario", revisor: "revisor" }[e.responsable];
  if (rol) (acc[rol] ??= []).push(estado);
  return acc;
}, {});

// Trámites que esperan una acción de la persona que inició sesión
export async function bandeja(req, res) {
  const u = req.session.usuario;
  // Estados donde puede actuar (un rol combinado suma los de cada permiso)
  const estados = Object.entries(ESTADOS_POR_ROL).filter(([rol]) => tieneRol(u, rol)).flatMap(([, e]) => e);
  const filtro = { estado: { $in: estados } };
  if (u.rol === "director") filtro.director = u.correo;
  if (u.rol === "subsecretario") filtro.ordenador = u.correo;
  // Revisores (también quien es administración y revisor): solo los trámites que creó
  if (tieneRol(u, "revisor")) filtro.revisor = u.correo;

  const esOrdenador = u.rol === "subsecretario";
  // El ordenador del gasto no registra pasos: su bandeja muestra lo que espera su firma en BOGDATA
  const candidatos = esOrdenador
    ? await Tramite.find({ ordenador: u.correo, estado: { $in: ESPERAN_ORDENADOR } }).sort({ ultimoEventoEn: 1 }).lean()
    : await Tramite.find(filtro).sort({ ultimoEventoEn: 1 }).lean();
  const pendientes = await conEspera(esOrdenador ? candidatos : candidatos.filter((t) => esResponsable(t, u)));

  // Firmantes (presupuesto y ordenador): todos sus trámites en curso, para seguir el proceso
  const campoFirmante = { director: "director", subsecretario: "ordenador", revisor: "revisor", admin_revisor: "revisor" }[u.rol];
  const enCursoLista = campoFirmante
    ? await conEspera(await Tramite.find({ [campoFirmante]: u.correo, estado: { $nin: ["LIBERADO", "ANULADO"] } }).sort({ ultimoEventoEn: -1 }).limit(100).lean())
    : null;

  const enCurso = await Tramite.countDocuments({
    estado: { $nin: ["LIBERADO", "ANULADO"] },
    ...filtroPropio(u),
    ...(tieneRol(u, "revisor") && { revisor: u.correo }),
  });

  res.render("bandeja/bandeja", {
    titulo: "Mi bandeja",
    pendientes,
    enCurso,
    enCursoLista,
    esOrdenador,
    esperaDe,
  });
}
