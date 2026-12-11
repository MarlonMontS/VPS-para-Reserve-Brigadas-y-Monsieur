/**
 * Catálogo de ángulos narrativos.
 *
 * Un ángulo es "de qué va esta pieza". Es lo que evita que 51 venues produzcan
 * 51 piezas idénticas con la foto cambiada.
 *
 * Cada ángulo declara `aplica(v)`: solo se ofrece si el venue TIENE ese dato.
 * Esto es la barrera anti-invento — el motor no puede proponer un ángulo de
 * "capilla propia" a un venue del que no consta que tenga capilla.
 */

const tiene = (v, campo, ...palabras) => {
  const t = `${v[campo] ?? ""}`.toLowerCase()
  return palabras.some((p) => t.includes(p))
}
const enCualquiera = (v, ...palabras) => {
  const t = [v.descripcion, v.espacios, v.incluye, v.titulo].join(" ").toLowerCase()
  return palabras.some((p) => t.includes(p))
}
const numero = (s) => {
  const m = `${s ?? ""}`.replace(/,/g, "").match(/\d+/g)
  return m ? Math.max(...m.map(Number)) : null
}

export const ANGULOS = [
  {
    id: "capacidad",
    titulo: "Cabe tu lista de invitados",
    pregunta: "¿Cuánta gente cabe y en qué montaje?",
    aplica: (v) => !!numero(v.capacidad),
    datos: (v) => ({ capacidad: v.capacidad, espacios: v.espacios }),
  },
  {
    id: "precio",
    titulo: "Cuánto cuesta de verdad",
    pregunta: "¿Qué entra en el precio y qué no?",
    aplica: (v) => !!v.precio && !/solicitar/i.test(v.precio),
    datos: (v) => ({ precio: v.precio, incluye: v.incluye, noIncluye: v.noIncluye }),
  },
  {
    id: "incluye",
    titulo: "Lo que incluye y lo que no",
    pregunta: "¿Qué vas a tener que contratar aparte?",
    aplica: (v) => v.incluye.length > 40 && !/^solicitar/i.test(v.incluye),
    datos: (v) => ({ incluye: v.incluye, noIncluye: v.noIncluye }),
  },
  {
    id: "espacios",
    titulo: "Recorrido por los espacios",
    pregunta: "¿Dónde pasa cada momento de la boda?",
    aplica: (v) => v.espacios.length > 30,
    datos: (v) => ({ espacios: v.espacios, capacidad: v.capacidad }),
  },
  {
    id: "ceremonia-en-sitio",
    titulo: "Ceremonia y fiesta en el mismo lugar",
    pregunta: "¿Se puede casar aquí sin mover a los invitados?",
    aplica: (v) => enCualquiera(v, "capilla", "iglesia", "ceremonia religiosa", "altar"),
    datos: (v) => ({ espacios: v.espacios, descripcion: v.descripcion }),
  },
  {
    id: "hospedaje",
    titulo: "Boda de destino con hospedaje",
    pregunta: "¿Se pueden quedar los invitados en el lugar?",
    aplica: (v) => enCualquiera(v, "hospedaje", "habitacion", "habitación", "suite", "hotel"),
    datos: (v) => ({ incluye: v.incluye, descripcion: v.descripcion }),
  },
  {
    id: "exclusividad",
    titulo: "Un solo evento al día",
    pregunta: "¿Vas a compartir el lugar con otra boda?",
    aplica: (v) => enCualquiera(v, "un solo evento", "un evento por día", "exclusiv"),
    datos: (v) => ({ incluye: v.incluye, tiempoRenta: v.tiempoRenta }),
  },
  {
    id: "historia",
    titulo: "La historia del lugar",
    pregunta: "¿Qué era esto antes de ser un venue?",
    aplica: (v) => enCualquiera(v, "hacienda", "convento", "siglo", "18", "19", "casona", "virreinal", "histórico", "1"),
    datos: (v) => ({ descripcion: v.descripcion }),
  },
  {
    id: "entorno",
    titulo: "Dónde está y qué hay alrededor",
    pregunta: "¿Cómo llegan tus invitados y qué ven al salir?",
    aplica: (v) => !!v.direccion && !!v.ciudad,
    datos: (v) => ({ direccion: v.direccion, ciudad: v.ciudad, descripcion: v.descripcion }),
  },
  {
    id: "tiempo-renta",
    titulo: "Cuántas horas tienes el lugar",
    pregunta: "¿A qué hora te tienes que ir?",
    aplica: (v) => v.tiempoRenta.length > 5,
    datos: (v) => ({ tiempoRenta: v.tiempoRenta, horaExtra: v.horaExtra }),
  },
  {
    id: "galeria",
    titulo: "Solo el lugar, sin texto de más",
    pregunta: "¿Cómo se ve realmente?",
    aplica: (v) => v.imagenes.unicas.length >= 6,
    datos: (v) => ({ descripcion: v.descripcion }),
  },
]

export const porId = (id) => ANGULOS.find((a) => a.id === id)

/** Ángulos que este venue soporta con datos reales. */
export function disponibles(venue) {
  return ANGULOS.filter((a) => a.aplica(venue))
}
