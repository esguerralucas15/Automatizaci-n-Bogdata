// Convierte las claves de notificar (flujo.js) en direcciones de correo.
//   director | revisor -> el correo asignado en el trámite
//   ordenador -> el ordenador asignado y las personas de apoyo de su subsecretaría (apoyos)
//   admin  -> todas las personas activas con rol admin
// copias: correos que van en copia para esta acción (services/copias.js)
// Quien registró el paso no se envía correo a sí mismo.
export function resolverDestinatarios(claves, tramite, { admins = [], adminRevisores = [], copias = [], apoyos = [], autor = null }) {
  const para = new Set();
  const cc = new Set();
  for (const clave of claves) {
    if (["director", "revisor"].includes(clave) && tramite[clave]) para.add(tramite[clave]);
    else if (clave === "admin") admins.forEach((c) => para.add(c));
    else if (clave === "adminRevisor") (adminRevisores.length ? adminRevisores : admins).forEach((c) => para.add(c));
    else if (clave === "ordenador" || clave === "apoyoOrdenador") {
      // Al ordenador del gasto y a la persona que lo apoya a firmar (los dos)
      if (tramite.ordenador) para.add(tramite.ordenador);
      apoyos.forEach((c) => para.add(c));
    }
  }
  copias.forEach((c) => cc.add(c.correo ?? c));
  if (autor) {
    para.delete(autor);
    cc.delete(autor);
  }
  for (const c of para) cc.delete(c);
  return { para: [...para], cc: [...cc] };
}
