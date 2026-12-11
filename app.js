let ordenes = [];
let filtradas = [];
let indiceSeleccionado = -1;
let sortField = null;
let ordenAsc = true;
let seleccionados = new Set(); // Para guardar los IDs de las órdenes seleccionadas
const ODOO_BASE_URL = "https://technohealth.odoo.com/odoo/orders";
const ODOO_ID_OFFSET = 3;

/* =========================
   RECUPERO - ESTADOS
   El botón de cada fila cicla en este orden.
========================= */
const ESTADOS_RECUPERO = [
  { key: "no_pedido",     label: "No Pedido"    },
  { key: "completo",      label: "Completo"     },
  { key: "faltan",        label: "Faltan cosas" }
];

function labelEstadoRecupero(key){
  const e = ESTADOS_RECUPERO.find(e => e.key === key);
  return e ? e.label : ESTADOS_RECUPERO[0].label;
}

function buscarOrdenPorId(ordenId){
  return ordenes.find(o => o.Orden === ordenId);
}

/* =========================
   RECUPERO - HISTORIAL PERSISTENTE POR N° DE ORDEN (localStorage)
   Objetivo: que el estado de recupero de una orden (Nº X) se recuerde
   aunque cargues un CSV/Excel distinto más adelante (ej. una versión
   actualizada del mismo listado). A diferencia del "respaldo de sesión"
   de más abajo, ESTE historial NO se borra al cargar un archivo nuevo.
   Vive solo en este navegador (no es un backend ni la nube), así que
   no se comparte entre computadoras.
========================= */
/** Devuelve una versión "debounced" de fn: si se la llama varias veces seguidas
 * y rápido, solo ejecuta la última, esperando `espera` ms de pausa. Lo usamos
 * para no re-escribir localStorage entero en cada click cuando el usuario
 * pinta varios productos seguidos (ej. en Modo Seba). */
function debounce(fn, espera){
  let temporizador = null;
  return (...args) => {
    clearTimeout(temporizador);
    temporizador = setTimeout(() => fn(...args), espera);
  };
}

const HISTORIAL_KEY_ESTADOS = "recuperoTH_historialEstados_v1";
let _cacheHistorialEstados = null;

function cargarHistorialEstados(){
  if(_cacheHistorialEstados === null){
    try{
      _cacheHistorialEstados = JSON.parse(localStorage.getItem(HISTORIAL_KEY_ESTADOS)) || {};
    }catch(e){
      console.warn("Historial de estados corrupto, se descarta:", e);
      _cacheHistorialEstados = {};
    }
  }
  return _cacheHistorialEstados;
}

const _persistirHistorialEstadosDebounced = debounce(() => {
  try{ localStorage.setItem(HISTORIAL_KEY_ESTADOS, JSON.stringify(cargarHistorialEstados())); }
  catch(e){ console.warn("No se pudo guardar el historial de estados:", e); }
}, 400);

function actualizarHistorialEstado(ordenId, estadoKey){
  const historial = cargarHistorialEstados();
  historial[ordenId] = estadoKey;
  _persistirHistorialEstadosDebounced();
}

function borrarHistorialEstados(){
  if(!confirm("¿Borrar el historial de estados de recupero guardado en este navegador? Esta acción no se puede deshacer.")) return;
  localStorage.removeItem(HISTORIAL_KEY_ESTADOS);
  _cacheHistorialEstados = {};
  alert("Historial de estados borrado.");
}

/* =========================
   SECRETARÍA
   Lista de valores abierta: cualquier operario puede agregar una
   Secretaría nueva desde el propio select de la fila ("+ Agregar nueva...").
   La asignación por orden funciona EXACTAMENTE igual que el Estado de
   Recupero: se guarda por Nº de Orden, sobrevive a cargar un archivo
   nuevo, y se sincroniza en vivo entre dispositivos vía Firebase.
========================= */
const SECRETARIAS_LISTA_KEY = "recuperoTH_listaSecretarias_v1";
const HISTORIAL_KEY_SECRETARIA = "recuperoTH_historialSecretaria_v1";

let listaSecretarias = [];          // lista compartida de valores disponibles
let secretariasRef = null;          // ref de Firebase para la lista
let secretariaPorOrdenRef = null;   // ref de Firebase para la asignación por orden
let secretariaRemotaCache = {};     // último snapshot remoto, para aplicar al cargar un archivo nuevo

function cargarListaSecretariasLocal(){
  try{ return JSON.parse(localStorage.getItem(SECRETARIAS_LISTA_KEY)) || []; }
  catch(e){ console.warn("Lista de secretarías corrupta, se descarta:", e); return []; }
}

function guardarListaSecretariasLocal(lista){
  try{ localStorage.setItem(SECRETARIAS_LISTA_KEY, JSON.stringify(lista)); }
  catch(e){ console.warn("No se pudo guardar la lista de secretarías:", e); }
}

listaSecretarias = cargarListaSecretariasLocal();

let _cacheHistorialSecretaria = null;

function cargarHistorialSecretaria(){
  if(_cacheHistorialSecretaria === null){
    try{ _cacheHistorialSecretaria = JSON.parse(localStorage.getItem(HISTORIAL_KEY_SECRETARIA)) || {}; }
    catch(e){ console.warn("Historial de secretarías corrupto, se descarta:", e); _cacheHistorialSecretaria = {}; }
  }
  return _cacheHistorialSecretaria;
}

const _persistirHistorialSecretariaDebounced = debounce(() => {
  try{ localStorage.setItem(HISTORIAL_KEY_SECRETARIA, JSON.stringify(cargarHistorialSecretaria())); }
  catch(e){ console.warn("No se pudo guardar el historial de secretarías:", e); }
}, 400);

function actualizarHistorialSecretaria(ordenId, nombre){
  const historial = cargarHistorialSecretaria();
  if(nombre) historial[ordenId] = nombre; else delete historial[ordenId];
  _persistirHistorialSecretariaDebounced();
}

/**
 * Agrega una Secretaría nueva a la lista compartida (si no existe ya,
 * sin distinguir mayúsculas/minúsculas) y la sincroniza a Firebase.
 */
function agregarSecretaria(nombre){
  const limpio = (nombre || "").trim();
  if(!limpio) return;

  const yaExiste = listaSecretarias.some(s => s.toLowerCase() === limpio.toLowerCase());
  if(!yaExiste){
    listaSecretarias.push(limpio);
    listaSecretarias.sort((a,b) => a.localeCompare(b));
    guardarListaSecretariasLocal(listaSecretarias);
    actualizarSelectsSecretaria();
  }

  if(firebaseListo && secretariasRef){
    secretariasRef.push(limpio).catch(e => console.warn("No se pudo sincronizar la nueva Secretaría:", e));
  }
}

function publicarSecretariaRemota(ordenId, nombre){
  if(!firebaseListo || !secretariaPorOrdenRef) return;
  secretariaPorOrdenRef.child(ordenId).set({
    secretaria: nombre,
    ts: firebase.database.ServerValue.TIMESTAMP
  }).catch(e => console.warn("No se pudo sincronizar la Secretaría en la nube:", e));
}

/**
 * Asigna una Secretaría a una orden (en memoria + DOM visible + historial
 * local), sin importar si vino de un click local o de una actualización
 * remota de otro dispositivo.
 */
function aplicarCambioSecretaria(ordenId, nombre, { publicarRemoto = false } = {}){
  const orden = buscarOrdenPorId(ordenId);

  actualizarHistorialSecretaria(ordenId, nombre);

  if(orden){
    orden.Secretaria = nombre || "";

    // Puede haber más de un select de Secretaría en pantalla para esta
    // orden (la fila de la tabla desktop, y el del detalle si está abierto)
    document.querySelectorAll(`.select-secretaria[data-id="${CSS.escape(ordenId)}"]`).forEach(sel => {
      sel.value = orden.Secretaria;
    });

    // La Secretaría también vive en la cabecera de color de la tarjeta mobile: refrescarla ahí
    const fila = document.querySelector(`.fila[data-orden="${CSS.escape(ordenId)}"]`);
    const chip = fila ? fila.querySelector(".fila-cabecera .fila-secretaria-chip") : null;
    if(chip){
      chip.textContent = orden.Secretaria || "Sin asignar";
      chip.classList.toggle("sin-asignar", !orden.Secretaria);
    }
  }

  if(publicarRemoto) publicarSecretariaRemota(ordenId, nombre);
}

/** Maneja el cambio del select de Secretaría de una fila, incluida la opción "+ Agregar nueva...". */
function manejarCambioSecretariaSelect(selectEl, ordenId){
  const valor = selectEl.value;

  if(valor === "__nueva__"){
    const nombre = prompt("Nombre de la nueva Secretaría:");
    const limpio = (nombre || "").trim();
    if(!limpio){
      const orden = buscarOrdenPorId(ordenId);
      selectEl.value = (orden && orden.Secretaria) || "";
      return;
    }
    agregarSecretaria(limpio);
    aplicarCambioSecretaria(ordenId, limpio, { publicarRemoto: true });
    return;
  }

  aplicarCambioSecretaria(ordenId, valor, { publicarRemoto: true });
}

/** Arma las <option> del select de Secretaría, con la actual ya seleccionada. */
function opcionesSecretariaHTML(seleccionActual){
  const actual = seleccionActual || "";
  const opciones = listaSecretarias.map(s =>
    `<option value="${s}" ${s === actual ? "selected" : ""}>${s}</option>`
  ).join("");
  return `<option value="" ${!actual ? "selected" : ""}>— Sin asignar —</option>${opciones}<option value="__nueva__">+ Agregar nueva…</option>`;
}

/** Refresca las <option> de todos los selects de Secretaría visibles y del filtro, sin perder la selección de cada uno. */
function actualizarSelectsSecretaria(){
  document.querySelectorAll(".select-secretaria").forEach(sel => {
    const orden = buscarOrdenPorId(sel.dataset.id);
    sel.innerHTML = opcionesSecretariaHTML(orden ? orden.Secretaria : sel.value);
  });
  fillSecretariaFiltro();
}

/* =========================
   FAVORITO (toggle manual)
   Antes venía solo del Excel (de solo lectura). Ahora se puede marcar/
   desmarcar a mano desde el detalle de la orden, con el mismo patrón de
   historial local + sincronización en vivo que el resto.
========================= */
const HISTORIAL_KEY_FAVORITO = "recuperoTH_historialFavorito_v1";
let favoritoRef = null;
let favoritoRemotoCache = {};

function cargarHistorialFavorito(){
  try{ return JSON.parse(localStorage.getItem(HISTORIAL_KEY_FAVORITO)) || {}; }
  catch(e){ console.warn("Historial de favoritos corrupto, se descarta:", e); return {}; }
}

function actualizarHistorialFavorito(ordenId, esFav){
  try{
    const historial = cargarHistorialFavorito();
    historial[ordenId] = !!esFav;
    localStorage.setItem(HISTORIAL_KEY_FAVORITO, JSON.stringify(historial));
  }catch(e){ console.warn("No se pudo guardar el historial de favoritos:", e); }
}

function publicarFavoritoRemoto(ordenId, esFav){
  if(!firebaseListo || !favoritoRef) return;
  favoritoRef.child(ordenId).set({
    favorito: !!esFav,
    ts: firebase.database.ServerValue.TIMESTAMP
  }).catch(e => console.warn("No se pudo sincronizar el favorito en la nube:", e));
}

function esOrdenFavorita(o){
  return o.Favorito === "FAVORITO" || o.Favorito === "SI" || o.Favorito === true;
}

/** Aplica el estado de favorito a una orden (memoria + DOM + historial local). */
function aplicarCambioFavorito(ordenId, esFav, { publicarRemoto = false } = {}){
  actualizarHistorialFavorito(ordenId, esFav);

  const orden = buscarOrdenPorId(ordenId);
  if(orden){
    orden.Favorito = esFav ? "FAVORITO" : "";

    // Repintar la card de la lista si está visible
    const fila = document.querySelector(`.fila[data-orden="${CSS.escape(ordenId)}"]`);
    if(fila) fila.classList.toggle("favorito", esFav);

    // Repintar el borde dorado de la fila de tabla desktop
    const filaTabla = document.querySelector(`tr[data-orden-tabla="${CSS.escape(ordenId)}"]`);
    if(filaTabla) filaTabla.classList.toggle("favorito", esFav);

    // Refrescar el detalle si es la orden abierta
    if(indiceSeleccionado >= 0 && filtradas[indiceSeleccionado] && filtradas[indiceSeleccionado].Orden === ordenId){
      mostrar(orden);
    }
    actualizarLabelsInformativos();
  }

  if(publicarRemoto) publicarFavoritoRemoto(ordenId, esFav);
}

/** Click en "Marcar/Quitar como favorito" en el detalle de la orden. */
function toggleFavorito(ordenId){
  const orden = buscarOrdenPorId(ordenId);
  if(!orden) return;
  const nuevoValor = !esOrdenFavorita(orden);
  aplicarCambioFavorito(ordenId, nuevoValor, { publicarRemoto: true });
}

/* =========================
   ESTADO POR PRODUCTO (detalle de cada orden)
   Click en la fila de un producto para marcarlo como "Usado con Sticker"
   (azul), "Para Devolver" (verde), o volver a blanco (ninguno aplica /
   falta algo). Funciona con el mismo patrón que Estado de Recupero y
   Secretaría: se guarda por producto, sobrevive a un archivo nuevo, y
   se sincroniza en vivo entre dispositivos.
   Como el detalle no trae un ID único de Odoo, la "clave" de cada
   producto se arma combinando Nº de Orden + Remito + Producto + Lote +
   Serie (lo suficiente para identificar esa línea puntual).
========================= */
const HISTORIAL_KEY_PRODUCTO = "recuperoTH_historialProductoEstado_v1";
const ESTADOS_PRODUCTO = ["", "sticker", "devolver"]; // ciclo: ninguno → sticker → devolver → ninguno

let productoEstadoRef = null;
let productoEstadoRemotoCache = {};

/** Firebase no admite . # $ [ ] / en las claves; los reemplazamos. */
function sanearClaveFirebase(str){
  const limpio = (str || "").toString().trim().replace(/[.#$\[\]\/]/g, "_");
  return limpio || "x";
}

/** Escapa un valor para insertarlo de forma segura dentro de un atributo HTML (comillas, &, <, >). */
function escapeHtmlAttr(str){
  return (str || "").toString()
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function construirClaveProducto(ordenId, d){
  return [ordenId, d.Remito, d.Producto, d.Lote, d.Serie].map(sanearClaveFirebase).join("__");
}

/**
 * 🔴 FIX: cuando 2 o más productos de la MISMA orden no tienen datos que
 * los distingan (mismo Remito+Producto+Lote+Serie — pasa con el desglose
 * por unidad cuando Odoo no trae series distintas para cada unidad),
 * construirClaveProducto() les daba la MISMA clave. Como el color de cada
 * producto se guarda por clave, tocar uno pintaba a todos los que
 * compartían esa clave. Acá desambiguamos agregando un sufijo a partir
 * de la 2da repetición (la 1ra queda igual que antes, para no romper
 * los colores ya guardados).
 */
function construirClavesProductosOrden(ordenId, detalles){
  const contador = {};
  return (detalles || []).map(d => {
    const base = construirClaveProducto(ordenId, d);
    contador[base] = (contador[base] || 0) + 1;
    return contador[base] === 1 ? base : `${base}__dup${contador[base]}`;
  });
}

let _cacheHistorialProducto = null;

function cargarHistorialProducto(){
  if(_cacheHistorialProducto === null){
    try{ _cacheHistorialProducto = JSON.parse(localStorage.getItem(HISTORIAL_KEY_PRODUCTO)) || {}; }
    catch(e){ console.warn("Historial de estado por producto corrupto, se descarta:", e); _cacheHistorialProducto = {}; }
  }
  return _cacheHistorialProducto;
}

const _persistirHistorialProductoDebounced = debounce(() => {
  try{ localStorage.setItem(HISTORIAL_KEY_PRODUCTO, JSON.stringify(cargarHistorialProducto())); }
  catch(e){ console.warn("No se pudo guardar el historial de estado por producto:", e); }
}, 400);

function actualizarHistorialProducto(clave, estado){
  const historial = cargarHistorialProducto();
  if(estado) historial[clave] = estado; else delete historial[clave];
  _persistirHistorialProductoDebounced();
}

function publicarProductoEstadoRemoto(clave, estado){
  if(!firebaseListo || !productoEstadoRef) return;
  productoEstadoRef.child(clave).set({
    estado: estado,
    ts: firebase.database.ServerValue.TIMESTAMP
  }).catch(e => {
    console.warn("No se pudo sincronizar el estado del producto en la nube:", e);
    alert("No se pudo guardar este color en la nube (no se va a ver en los otros dispositivos). Revisá la consola (F12) o las reglas de Firebase.\n\nDetalle: " + (e && e.message ? e.message : e));
  });
}

function claseFilaProducto(estado){
  if(estado === "sticker") return "fila-producto-sticker";
  if(estado === "devolver") return "fila-producto-devolver";
  return "";
}

/** Busca la fila de producto por su clave sin usar selectores CSS (más robusto: la descripción del producto puede traer caracteres que rompen un selector armado a mano). */
function buscarFilaProductoPorClave(clave){
  return Array.from(document.querySelectorAll(".fila-producto")).find(tr => tr.dataset.claveProducto === clave) || null;
}

function buscarFilasTablaProductoPorClave(clave){
  return Array.from(document.querySelectorAll(`tr[data-clave-producto-tabla="${CSS.escape(clave)}"]`));
}

/** Aplica un estado a una fila de producto (DOM + historial local), sin importar si vino de un click local o de otro dispositivo. */
function aplicarCambioProducto(clave, estado, { publicarRemoto = false } = {}){
  actualizarHistorialProducto(clave, estado);

  const clase = claseFilaProducto(estado);

  const fila = buscarFilaProductoPorClave(clave);
  if(fila){
    fila.classList.remove("fila-producto-sticker", "fila-producto-devolver");
    if(clase) fila.classList.add(clase);
  }

  buscarFilasTablaProductoPorClave(clave).forEach(filaTabla => {
    filaTabla.classList.remove("fila-producto-sticker", "fila-producto-devolver");
    if(clase) filaTabla.classList.add(clase);
  });

  if(publicarRemoto) publicarProductoEstadoRemoto(clave, estado);

  // 🔴 El Estado de Recupero de la orden dueña de este producto se
  // recalcula solo, según cómo quedó el coloreo de todos sus productos.
  const ordenId = clave.split("__")[0];
  recalcularEstadoOrden(ordenId);
}

/** Click en una fila de producto: cicla ninguno → sticker → devolver → ninguno. */
function cicloEstadoProducto(event, clave){
  event.stopPropagation();
  const actual = cargarHistorialProducto()[clave] || "";
  const idx = ESTADOS_PRODUCTO.indexOf(actual);
  const nuevo = ESTADOS_PRODUCTO[(idx + 1) % ESTADOS_PRODUCTO.length];
  aplicarCambioProducto(clave, nuevo, { publicarRemoto: true });
}

/* =========================
   RECUPERO - SINCRONIZACIÓN EN VIVO ENTRE DISPOSITIVOS (Firebase)
   Objetivo: que al tocar el botón de Recupero en una computadora, el
   cambio se vea al instante en las otras (celular, notebook, etc.).
   Requiere que /firebase-config.js tenga las credenciales del proyecto
   de Firebase (ver instrucciones en ese archivo). Si no está configurado,
   la app sigue funcionando igual que antes, solo que sin sincronizar.
========================= */
let firebaseListo = false;
let estadosRemotosRef = null;
let estadosRemotosCache = {}; // último snapshot conocido de Firebase, para aplicarlo también al cargar un archivo nuevo

function inicializarSyncRemoto(){
  const indicador = document.getElementById("syncStatus");

  if (typeof FIREBASE_CONFIG === "undefined" || !FIREBASE_CONFIG.apiKey || FIREBASE_CONFIG.apiKey === "TU_API_KEY") {
    console.warn("Firebase no está configurado (ver firebase-config.js). La sincronización en vivo está desactivada.");
    if (indicador) { indicador.textContent = "⚪ Sync no configurada"; indicador.title = "Completá firebase-config.js para activar la sincronización entre dispositivos"; }
    return;
  }

  try {
    firebase.initializeApp(FIREBASE_CONFIG);
    estadosRemotosRef = firebase.database().ref("estadosRecupero");
    firebaseListo = true;

    // Estado de conexión (path especial de Firebase RTDB)
    firebase.database().ref(".info/connected").on("value", snap => {
      const conectado = snap.val() === true;
      if (indicador) {
        indicador.textContent = conectado ? "🟢 Sincronizado" : "🔴 Sin conexión";
        indicador.title = conectado
          ? "Los cambios de estado se comparten en vivo con los otros dispositivos"
          : "Sin conexión a la nube: los cambios se guardan localmente y se sincronizan al reconectar";
      }
    });

    // Escuchamos TODOS los cambios remotos (de cualquier dispositivo) en vivo
    estadosRemotosRef.on("value", snapshot => {
      const remoto = snapshot.val() || {};
      estadosRemotosCache = remoto;
      // 🔴 FIX: el Estado de Recupero ahora es AUTOMÁTICO (sale del coloreo
      // de los productos). Antes acá se aplicaba el valor guardado en la
      // nube y pisaba al calculado (quedaba "Faltan cosas" aunque todos los
      // productos estuvieran pintados). Ahora se recalcula siempre.
      Object.keys(remoto).forEach(ordenId => {
        recalcularEstadoOrden(ordenId);
      });

      // 🔴 Subimos automáticamente los estados que ya teníamos guardados
      // localmente (ej. cargados antes de terminar de configurar Firebase)
      // y que todavía no están en la nube. Así no se pierden ni hay que
      // volver a cargarlos a mano.
      const historialLocalEstados = cargarHistorialEstados();
      Object.keys(historialLocalEstados).forEach(ordenId => {
        if(!remoto[ordenId]) publicarEstadoRemoto(ordenId, historialLocalEstados[ordenId]);
      });
    });

    // --- Secretaría: lista compartida ---
    secretariasRef = firebase.database().ref("secretarias");
    secretariasRef.on("value", snapshot => {
      const val = snapshot.val() || {};
      const remotas = Object.values(val).filter(Boolean);

      // 🔴 FIX: antes esto pisaba directamente la lista local con la
      // remota. Si la remota llegaba vacía (recién conectado Firebase),
      // borraba las secretarías que ya tenías cargadas localmente. Ahora
      // fusionamos ambas listas en vez de pisar.
      const localesNoSubidas = listaSecretarias.filter(local =>
        !remotas.some(r => r.toLowerCase() === local.toLowerCase())
      );

      listaSecretarias = [...new Set([...remotas, ...localesNoSubidas])].sort((a,b) => a.localeCompare(b));
      guardarListaSecretariasLocal(listaSecretarias);
      actualizarSelectsSecretaria();

      // Subimos automáticamente a Firebase las que todavía no estaban ahí
      localesNoSubidas.forEach(nombre => secretariasRef.push(nombre));
    });

    // --- Secretaría: asignación por orden ---
    secretariaPorOrdenRef = firebase.database().ref("secretariaPorOrden");
    secretariaPorOrdenRef.on("value", snapshot => {
      const remoto = snapshot.val() || {};
      secretariaRemotaCache = remoto;
      Object.keys(remoto).forEach(ordenId => {
        aplicarCambioSecretaria(ordenId, remoto[ordenId].secretaria, { publicarRemoto: false });
      });

      // 🔴 Igual que con los estados: subimos automáticamente las
      // asignaciones por orden que ya teníamos guardadas localmente y
      // todavía no están en la nube.
      const historialLocalSecretaria = cargarHistorialSecretaria();
      Object.keys(historialLocalSecretaria).forEach(ordenId => {
        if(!remoto[ordenId]) publicarSecretariaRemota(ordenId, historialLocalSecretaria[ordenId]);
      });
    });

    // --- Favorito ---
    favoritoRef = firebase.database().ref("favoritoOrden");
    favoritoRef.on("value", snapshot => {
      const remoto = snapshot.val() || {};
      favoritoRemotoCache = remoto;
      Object.keys(remoto).forEach(ordenId => {
        aplicarCambioFavorito(ordenId, !!(remoto[ordenId] && remoto[ordenId].favorito), { publicarRemoto: false });
      });

      // Subimos automáticamente lo que ya teníamos guardado localmente
      // y todavía no está en la nube (mismo mecanismo que el resto).
      const historialLocalFavorito = cargarHistorialFavorito();
      Object.keys(historialLocalFavorito).forEach(ordenId => {
        if(!remoto[ordenId]) publicarFavoritoRemoto(ordenId, historialLocalFavorito[ordenId]);
      });
    });

    // --- Estado por producto (Usado con Sticker / Para Devolver) ---
    productoEstadoRef = firebase.database().ref("productoEstado");
    productoEstadoRef.on("value", snapshot => {
      const remoto = snapshot.val() || {};
      productoEstadoRemotoCache = remoto;
      Object.keys(remoto).forEach(clave => {
        aplicarCambioProducto(clave, remoto[clave].estado, { publicarRemoto: false });
      });

      // Subimos automáticamente lo que ya teníamos guardado localmente
      // y todavía no está en la nube (mismo mecanismo que Estado/Secretaría).
      const historialLocalProducto = cargarHistorialProducto();
      Object.keys(historialLocalProducto).forEach(clave => {
        if(!remoto[clave]) publicarProductoEstadoRemoto(clave, historialLocalProducto[clave]);
      });
    });
  } catch (e) {
    console.warn("No se pudo inicializar la sincronización remota:", e);
    if (indicador) { indicador.textContent = "🔴 Error de sync"; }
  }
}

function publicarEstadoRemoto(ordenId, estadoKey){
  if (!firebaseListo || !estadosRemotosRef) return;
  estadosRemotosRef.child(ordenId).set({
    estado: estadoKey,
    ts: firebase.database.ServerValue.TIMESTAMP
  }).catch(e => console.warn("No se pudo sincronizar el estado en la nube:", e));
}

/**
 * Aplica un estado de recupero a una orden (en memoria + DOM visible + chip
 * de detalle + historial local), sin importar si vino de un click local o
 * de una actualización remota de otro dispositivo. Si publicarRemoto es
 * true, además lo empuja a Firebase para que lo vean los demás.
 */
function aplicarCambioEstado(ordenId, estadoKey, { publicarRemoto = false } = {}){
  const orden = buscarOrdenPorId(ordenId);

  // Igual guardamos en el historial local aunque la orden no esté cargada
  // ahora mismo, para que aparezca correcta si se carga más tarde.
  actualizarHistorialEstado(ordenId, estadoKey);

  if (orden) {
    orden.EstadoRecupero = estadoKey;

    // Tarjeta mobile: repintar la cabecera de color
    const fila = document.querySelector(`.fila[data-orden="${CSS.escape(ordenId)}"]`);
    if (fila) {
      const cabeceraFila = fila.querySelector(".fila-cabecera");
      if (cabeceraFila) {
        cabeceraFila.className = `fila-cabecera estado-bg-${estadoKey}`;
      }
    }

    // Fila de tabla desktop: repintar la clase de color (ya no hay celda de texto de Estado)
    const filaTabla = document.querySelector(`tr[data-orden-tabla="${CSS.escape(ordenId)}"]`);
    if (filaTabla) {
      const esFavTabla = filaTabla.classList.contains("favorito");
      filaTabla.className = `recupero-${estadoKey} ${esFavTabla ? 'favorito' : ''}`;
    }

    // Si el detalle de esta orden está abierto, mostrar() ya refresca el chip de Recupero ahí
    if (indiceSeleccionado >= 0 && filtradas[indiceSeleccionado] && filtradas[indiceSeleccionado].Orden === ordenId) {
      mostrar(orden);
    }

    guardarBackupEstados();
    actualizarLabelsInformativos();
  }

  if (publicarRemoto) publicarEstadoRemoto(ordenId, estadoKey);
}

/* =========================
   RECUPERO - RESPALDO AUTOMÁTICO (localStorage)
   Objetivo: que un refresh accidental del navegador no borre
   una sesión de recupero en curso. NO es un backend ni la nube:
   vive solo en este navegador y se borra al cargar un archivo nuevo.
========================= */
const BACKUP_KEY_DATOS = "recuperoTH_backup_datos_v1";
const BACKUP_KEY_ESTADOS = "recuperoTH_backup_estados_v1";
const BACKUP_KEY_META = "recuperoTH_backup_meta_v1";

let nombreArchivoActual = "";

function guardarBackupDatos(dataCruda){
  try{
    localStorage.setItem(BACKUP_KEY_DATOS, JSON.stringify(dataCruda));
    localStorage.setItem(BACKUP_KEY_META, JSON.stringify({
      archivo: nombreArchivoActual || "archivo sin nombre",
      fecha: new Date().toLocaleString("es-AR")
    }));
  }catch(e){
    console.warn("No se pudo guardar el respaldo local (datos):", e);
  }
}

const guardarBackupEstados = debounce(() => {
  try{
    const mapaEstados = {};
    ordenes.forEach(o=>{
      mapaEstados[o.Orden] = {
        EstadoRecupero: o.EstadoRecupero
      };
    });
    localStorage.setItem(BACKUP_KEY_ESTADOS, JSON.stringify(mapaEstados));
  }catch(e){
    console.warn("No se pudo guardar el respaldo local (estados):", e);
  }
}, 400);

function borrarBackup(){
  localStorage.removeItem(BACKUP_KEY_DATOS);
  localStorage.removeItem(BACKUP_KEY_ESTADOS);
  localStorage.removeItem(BACKUP_KEY_META);
}

function ocultarBackupBanner(){
  const banner = document.getElementById("backupBanner");
  if(banner) banner.classList.add("hidden");
}

function intentarRestaurarBackup(){
  const dataCruda = localStorage.getItem(BACKUP_KEY_DATOS);
  if(!dataCruda) return;

  const banner = document.getElementById("backupBanner");
  const info = document.getElementById("backupBannerInfo");
  if(!banner || !info) return;

  let metaObj = {};
  try{ metaObj = JSON.parse(localStorage.getItem(BACKUP_KEY_META)) || {}; }catch(e){ metaObj = {}; }

  info.textContent = `⚠ Hay una sesión de recupero sin exportar (${metaObj.archivo || "archivo"}, cargada ${metaObj.fecha || ""}). ¿Restaurarla?`;
  banner.classList.remove("hidden");
}


function restaurarBackup(){
  const dataCrudaTxt = localStorage.getItem(BACKUP_KEY_DATOS);
  const estadosTxt = localStorage.getItem(BACKUP_KEY_ESTADOS);
  if(!dataCrudaTxt){ ocultarBackupBanner(); return; }

  let data, mapaEstados;
  try{
    data = JSON.parse(dataCrudaTxt);
    mapaEstados = estadosTxt ? JSON.parse(estadosTxt) : {};
  }catch(e){
    console.warn("Respaldo local corrupto, se descarta:", e);
    borrarBackup();
    ocultarBackupBanner();
    return;
  }

  let metaObj = {};
  try{ metaObj = JSON.parse(localStorage.getItem(BACKUP_KEY_META)) || {}; }catch(e){ metaObj = {}; }
  nombreArchivoActual = metaObj.archivo || "Sesión restaurada";

  procesar(data);

  // Reaplicamos los estados y observaciones que estaban guardados
  // 🔴 FIX: el Estado de Recupero se calcula solo desde el coloreo de los
  // productos (procesar() ya lo hizo). No se restaura el valor guardado,
  // porque podía estar desactualizado y pisar al correcto.
  guardarBackupEstados();

  document.getElementById("fileName").textContent = nombreArchivoActual;
  document.getElementById("fileStatus").classList.remove("hidden");

  aplicarFiltros();
  actualizarLabelsInformativos();
  ocultarBackupBanner();
}

function descartarBackup(){
  borrarBackup();
  ocultarBackupBanner();
}

/* =========================
   INIT
========================= */


document.getElementById("buscadorGlobal")
  .addEventListener("input", aplicarFiltros);

inicializarSyncRemoto();

// Dentro de app.js, donde configures los eventos:
document.getElementById("btnExportarPDF").onclick = () => {
    exportarDetallePDF(filtradas, seleccionados);
};
document.getElementById("btnExportarPDFv2").onclick = () => {
    exportarDetallePDFv2(filtradas, seleccionados);
};
document.getElementById("btnExportarWhatsApp").onclick = () => {
    exportarMensajeWhatsApp(filtradas, seleccionados);
};

/* =========================
   MODAL DE FILTROS
========================= */

const modalFiltros = document.getElementById("modalFiltros");

function abrirModalFiltros(){
  modalFiltros.classList.remove("hidden");
}

function cerrarModalFiltros(){
  modalFiltros.classList.add("hidden");
}

document.getElementById("btnAbrirFiltros").onclick = abrirModalFiltros;
document.getElementById("btnCerrarFiltros").onclick = cerrarModalFiltros;
document.getElementById("btnAbrirFiltrosDesktop").onclick = abrirModalFiltros;

/* =========================
   OCULTAR / MOSTRAR KPIs Y FILTROS
========================= */
document.getElementById("btnTogglePanel").onclick = () => {
  const panel = document.getElementById("panelKpisFiltros");
  const oculto = panel.classList.toggle("hidden");
  document.getElementById("iconoOjoAbierto").classList.toggle("hidden", oculto);
  document.getElementById("iconoOjoCerrado").classList.toggle("hidden", !oculto);
  document.getElementById("textoTogglePanel").textContent = oculto ? "Mostrar KPIs y filtros" : "Ocultar KPIs y filtros";
};

document.getElementById("btnTogglePanelDesktop").onclick = () => {
  const panel = document.getElementById("panelKpisFiltrosDesktop");
  const oculto = panel.classList.toggle("hidden");
  document.getElementById("iconoOjoAbiertoDesktop").classList.toggle("hidden", oculto);
  document.getElementById("iconoOjoCerradoDesktop").classList.toggle("hidden", !oculto);
  document.querySelector(".barra-desktop-ordenes").classList.toggle("compacta", oculto);
};

/* Los filtros rápidos (Estado/Secretaría/Fecha) existen dos veces —
   versión mobile y versión desktop — y tienen que mantenerse iguales
   sea cual sea la que se use. */
function sincronizarParFiltro(idMobile, idDesktop){
  const elMobile = document.getElementById(idMobile);
  const elDesktop = document.getElementById(idDesktop);
  if(!elMobile || !elDesktop) return;
  elMobile.addEventListener("change", () => { elDesktop.value = elMobile.value; aplicarFiltros(); });
  elDesktop.addEventListener("change", () => { elMobile.value = elDesktop.value; aplicarFiltros(); });
}
sincronizarParFiltro("filtroEstadoRecupero", "filtroEstadoRecuperoDesktop");
sincronizarParFiltro("filtroSecretaria", "filtroSecretariaDesktop");
sincronizarParFiltro("filtroFecha", "filtroFechaDesktop");

/* =========================
   MENÚ (hamburguesa)
========================= */
const menuLateral = document.getElementById("menuLateral");

function abrirMenu(){ menuLateral.classList.remove("hidden"); }
function cerrarMenu(){ menuLateral.classList.add("hidden"); }

document.getElementById("btnMenu").onclick = abrirMenu;
document.getElementById("btnCerrarMenu").onclick = cerrarMenu;
menuLateral.addEventListener("click", e => { if(e.target === menuLateral) cerrarMenu(); });

/* =========================
   VOLVER AL LISTADO (mobile: la lista y el detalle no se ven juntos)
========================= */
document.getElementById("btnVolverListado").onclick = () => {
  document.getElementById("split").classList.remove("detalle-abierto");
};

/* Ícono de calendario junto a los filtros rápidos: enfoca el filtro de Fecha CX */
document.getElementById("btnFechaIcono").onclick = () => {
  document.getElementById("filtroFecha").focus();
};

/* El botón de "Borrar Historial" existe en dos lugares (menú y modal de filtros) */
document.getElementById("btnBorrarHistorial2").onclick = borrarHistorialEstados;

/* =========================
   PANTALLA COMPLETA
   Oculta la barra del navegador en tablets/celulares mientras se usa
   la app (se sale tocando el mismo botón o con el gesto propio del SO).
========================= */
const btnPantallaCompleta = document.getElementById("btnPantallaCompleta");

function estaEnPantallaCompleta(){
  return !!(document.fullscreenElement || document.webkitFullscreenElement);
}

function actualizarBotonPantallaCompleta(){
  if(!btnPantallaCompleta) return;
  btnPantallaCompleta.textContent = estaEnPantallaCompleta() ? "⛶ Salir de pantalla completa" : "⛶ Pantalla completa";
}

btnPantallaCompleta.onclick = () => {
  const el = document.documentElement;
  if(!estaEnPantallaCompleta()){
    const solicitar = el.requestFullscreen || el.webkitRequestFullscreen;
    if(solicitar) solicitar.call(el).catch(() => {
      alert("Este navegador no permite pantalla completa automática. Probá 'Agregar a pantalla de inicio' desde el menú del navegador: eso abre la app sin barras.");
    });
  } else {
    const salir = document.exitFullscreen || document.webkitExitFullscreen;
    if(salir) salir.call(document);
  }
};

document.addEventListener("fullscreenchange", actualizarBotonPantallaCompleta);
document.addEventListener("webkitfullscreenchange", actualizarBotonPantallaCompleta);

// Cerrar al hacer click afuera del panel (sobre el fondo oscuro)
modalFiltros.addEventListener("click", e => {
  if(e.target === modalFiltros) cerrarModalFiltros();
});

// Cerrar con la tecla Escape
document.addEventListener("keydown", e => {
  if(e.key === "Escape" && !modalFiltros.classList.contains("hidden")){
    cerrarModalFiltros();
  }
});

/* =========================
   DROPZONE (NUEVO)
========================= */

const dz = document.getElementById("dropzone");
const fileInput = document.getElementById("fileInput");

dz.addEventListener("dragover", e=>{
  e.preventDefault();
  dz.classList.add("hover");
});

dz.addEventListener("dragleave", ()=>{
  dz.classList.remove("hover");
});

dz.addEventListener("drop", e=>{
  e.preventDefault();
  dz.classList.remove("hover");

  const file = e.dataTransfer.files[0];
  fileInput.files = e.dataTransfer.files;

  handleFile(file);
});

fileInput.addEventListener("change", e=>{
  handleFile(e.target.files[0]);
});

/* =========================
   FILE LOAD
========================= */

function handleFile(file){

  if(!file) return;

  // Un archivo nuevo reinicia todo: se descarta cualquier respaldo previo
  ocultarBackupBanner();
  borrarBackup();
  nombreArchivoActual = file.name;

    limpiarDetalleOrden();
  seleccionados.clear();
  document.getElementById("selectAll").checked = false;

    actualizarLabelsInformativos();
   
  document.getElementById("fileName").textContent = file.name;
  document.getElementById("fileStatus").classList.remove("hidden");

  const ext = file.name.split(".").pop().toLowerCase();

  if(ext === "xlsx" || ext === "xls"){
    leerExcel(file);
  } else {
    // sigue funcionando CSV normal
    Papa.parse(file,{
      header:true,
      delimiter:";",
      skipEmptyLines:true,
      complete: res=>procesar(res.data)
    });
  }
}

/* =========================
   DATA
========================= */

function procesar(data){

  const map = {};

  data.forEach(r=>{

    // 🔴 NORMALIZAR HEADERS (BOM + espacios)
    const limpio = {};
    Object.keys(r).forEach(k=>{
      const key = k.replace(/\uFEFF/g, "").trim();
      limpio[key] = r[k];
    });

    r = limpio;

    if(!r.Orden) return;

    // 🔴 Normalizamos el Nº de Orden (trim) para que el cruce entre exports
    // de distintas personas no falle por un espacio de más al final/inicio.
    r.Orden = r.Orden.toString().trim();

    r.Paciente = (r.Apellido || "") + " " + (r.Nombre || "");
    r.Institucion = r.Institucion || "";
    r.Ciudad = r.Ciudad || "";
    r.Prioridad = r.Prioridad || "";
    r.Devolucion = r.Devolucion || "";
    r.Foja = r.Foja || "";
    r.CI = r.CI || "";
    r.Favorito = (r.Favorito || "").toUpperCase();
   
    if(!map[r.Orden]){
      map[r.Orden] = {...r, detalles:[], EstadoRecupero:"no_pedido"};
    }

    map[r.Orden].detalles.push(r);
  });

  ordenes = Object.values(map);

  // 🔴 Estado de Recupero AUTOMÁTICO: ya no se asigna a mano. Se calcula
  // según el coloreo de los productos de cada orden (ninguno pintado =
  // No Pedido, todos pintados = Completo, mezcla = Faltan Cosas).
  // Primero incorporamos el coloreo que ya llegó desde la nube (otro
  // dispositivo), así el estado se calcula con TODOS los productos pintados.
  Object.keys(productoEstadoRemotoCache || {}).forEach(clave => {
    const est = productoEstadoRemotoCache[clave] && productoEstadoRemotoCache[clave].estado;
    if(est) actualizarHistorialProducto(clave, est);
  });
  ordenes.forEach(o=>{
    o.EstadoRecupero = calcularEstadoRecuperoAutomatico(o.Orden, o.detalles);
  });

  // 🔴 Igual que antes: restauramos la Secretaría asignada
  // (historial local primero, Firebase después si ya llegó, con prioridad).
  const historialSecretaria = cargarHistorialSecretaria();
  ordenes.forEach(o=>{
    o.Secretaria = historialSecretaria[o.Orden] || "";
  });
  ordenes.forEach(o=>{
    if(secretariaRemotaCache[o.Orden]){
      o.Secretaria = secretariaRemotaCache[o.Orden].secretaria || "";
    }
  });

  // 🔴 Favorito: igual patrón. El historial local/remoto tiene prioridad
  // sobre lo que haya venido en el Excel, porque puede haberse cambiado
  // a mano después de exportar.
  const historialFavorito = cargarHistorialFavorito();
  ordenes.forEach(o=>{
    if(Object.prototype.hasOwnProperty.call(historialFavorito, o.Orden)){
      o.Favorito = historialFavorito[o.Orden] ? "FAVORITO" : "";
    }
  });
  ordenes.forEach(o=>{
    if(favoritoRemotoCache[o.Orden]){
      o.Favorito = favoritoRemotoCache[o.Orden].favorito ? "FAVORITO" : "";
    }
  });

  seleccionados.clear();
  document.getElementById("selectAll").checked = false;
  limpiarDetalleOrden();

  guardarBackupDatos(data);
  guardarBackupEstados();

  console.log("Órdenes cargadas:", ordenes.length);

  cargarFiltros();
  aplicarFiltros();
}

/* =========================
   FILTROS
========================= */

function cargarFiltros() {
    fillEstadoRecupero();
    fill("filtroPrioridad", "Prioridad");
    fillSecretariaFiltro();
    fill("filtroCiudad", "Ciudad");
    fill("filtroVendedor", "Vendedor");
    fill("filtroMedico", "Medico");

    document.getElementById("filtroFavorito").innerHTML = `
        <option value="">Todos</option>
        <option value="SI">Solo Favoritos</option>
        <option value="NO">Normales</option>
    `;

    fillBool("filtroDevolucion");
    fillBool("filtroFoja");
    fillBool("filtroCI");
    fillFecha();
    cargarInstituciones();

    // Escuchar cambios en todos los select y inputs de filtros
    // (tanto los del modal de Filtros como los rápidos de la barra de contadores)
    const controles = document.querySelectorAll('.filters select, .filters input, .filtros-rapidos select');
    controles.forEach(el => {
        el.addEventListener('change', aplicarFiltros);
        if(el.tagName === "INPUT") el.addEventListener('keyup', aplicarFiltros);
    });
   document.getElementById("btnLimpiar").onclick = borrarFiltros;
   document.getElementById("btnBorrarHistorial").onclick = borrarHistorialEstados;
   
}

function fill(id,campo){
  const sel=document.getElementById(id);
  const vals=[...new Set(ordenes.map(o=>o[campo]).filter(Boolean))];

  sel.innerHTML=`<option value="">Todos</option>`+
    vals.map(v=>`<option>${v}</option>`).join("");
}

function fillEstadoRecupero(){
  const html = `<option value="">Estado: Todos</option>` +
    ESTADOS_RECUPERO.map(e => `<option value="${e.key}">${e.label}</option>`).join("");
  const sel = document.getElementById("filtroEstadoRecupero");
  sel.innerHTML = html;
  const selD = document.getElementById("filtroEstadoRecuperoDesktop");
  if(selD) selD.innerHTML = html;
}

function fillSecretariaFiltro(){
  const sel = document.getElementById("filtroSecretaria");
  const selD = document.getElementById("filtroSecretariaDesktop");
  if(!sel) return;
  const actual = sel.value || (selD ? selD.value : "");
  const html = `<option value="">Secretaría: Todas</option>` +
    `<option value="__sin_asignar__">Sin Asignar</option>` +
    listaSecretarias.map(s => `<option value="${s}">${s}</option>`).join("");
  sel.innerHTML = html;
  if(selD) selD.innerHTML = html;
  if(actual === "__sin_asignar__" || listaSecretarias.includes(actual)){
    sel.value = actual;
    if(selD) selD.value = actual;
  }
}

function fillBool(id){
  document.getElementById(id).innerHTML=`
    <option value="">Todos</option>
    <option value="VERDADERO">SI</option>
    <option value="FALSO">NO</option>
  `;
}

function fillFecha(){
  const html = `
    <option value="">Fecha CX: Todas</option>
    <option value="realizadas">Realizadas</option>
    <option value="hoy">Hoy</option>
    <option value="pendientes">Sin realizar</option>
  `;
  document.getElementById("filtroFecha").innerHTML = html;
  const selD = document.getElementById("filtroFechaDesktop");
  if(selD) selD.innerHTML = html;
}

/* =========================
   FILTRAR
========================= */

/* =========================
   FILTRO EXTRA (desde gráficos de Estadísticas)
   Los gráficos filtran por dimensiones que no siempre tienen su propio
   select en el modal de Filtros (Obra Social, rango de Total, mes de
   Fecha CX, etc). En vez de armar un control dedicado para cada una,
   usamos este único filtro genérico: se activa al hacer click en un
   gráfico y se puede quitar con el botón del banner.
========================= */
let filtroExtra = null; // { tipo, valor, etiqueta } | null

function aplicarFiltroDesdeGrafico(tipo, valor, etiqueta){
  filtroExtra = { tipo, valor, etiqueta };
  mostrarVistaOrdenes();
  document.getElementById("bannerFiltroGraficoTexto").textContent = `Filtro desde gráfico: ${etiqueta}`;
  document.getElementById("bannerFiltroGrafico").classList.remove("hidden");
  aplicarFiltros();
}

/** Evalúa si una orden pasa el filtroExtra activo (true si no hay ninguno activo). */
function pasaFiltroExtra(o){
  if(!filtroExtra) return true;
  const { tipo, valor } = filtroExtra;

  if(tipo === "Institucion") return (o.Institucion || "Sin dato") === valor;
  if(tipo === "ObraSocial") return (o.ObraSocial || "Sin dato") === valor;
  if(tipo === "Secretaria") return (o.Secretaria || "Sin Asignar") === valor;
  if(tipo === "Prioridad") return (o.Prioridad || "Sin dato") === valor;
  if(tipo === "EstadoRecupero") return labelEstadoRecupero(o.EstadoRecupero) === valor;
  if(tipo === "OrdenExacta") return o.Orden === valor;
  if(tipo === "MesFechaCX") return obtenerMesAnoLabel(o.FechaCX) === valor;
  if(tipo === "RangoTotal"){
    const total = calcularTotalOrden(o);
    return total >= valor.min && total < valor.max;
  }
  return true;
}

function aplicarFiltros(){
  const f = id => document.getElementById(id).value;
  const texto = document.getElementById("buscadorGlobal").value.toLowerCase();

  const hoy = new Date();
  hoy.setHours(0,0,0,0);

  filtradas = ordenes.filter(o => {
    if(!pasaFiltroExtra(o)) return false;

    // Filtros de Selección Simple
    if(f("filtroEstadoRecupero") && o.EstadoRecupero !== f("filtroEstadoRecupero")) return false;

    if(f("filtroInstitucion") && o.Institucion !== f("filtroInstitucion")) return false;
    if(f("filtroCiudad") && o.Ciudad !== f("filtroCiudad")) return false;
    if(f("filtroPrioridad") && o.Prioridad !== f("filtroPrioridad")) return false;

    const valorFiltroSecretaria = f("filtroSecretaria");
    if(valorFiltroSecretaria === "__sin_asignar__"){
      if(o.Secretaria) return false;
    } else if(valorFiltroSecretaria && (o.Secretaria || "") !== valorFiltroSecretaria){
      return false;
    }

    if(f("filtroVendedor") && o.Vendedor !== f("filtroVendedor")) return false;
    if(f("filtroMedico") && o.Medico !== f("filtroMedico")) return false;

    // Filtros Booleanos
    if(f("filtroDevolucion") && o.Devolucion !== f("filtroDevolucion")) return false;
    if(f("filtroFoja") && o.Foja !== f("filtroFoja")) return false;
    if(f("filtroCI") && o.CI !== f("filtroCI")) return false;
    
    // Filtro Favoritos
    if(f("filtroFavorito")){
       const esFav = (o.Favorito === "FAVORITO" || o.Favorito === "SI");
       if(f("filtroFavorito") === "SI" && !esFav) return false;
       if(f("filtroFavorito") === "NO" && esFav) return false;
    }

    // Filtro de Fechas (CORREGIDO)
    if(f("filtroFecha")){
      // Convertimos DD/MM/YYYY a un objeto Date real para comparar
      const partes = o.FechaCX.split("/");
      if(partes.length !== 3) return false;
      const fechaCX = new Date(partes[2], partes[1] - 1, partes[0]);
      fechaCX.setHours(0,0,0,0);

      if(f("filtroFecha") === "realizadas" && fechaCX >= hoy) return false;
      if(f("filtroFecha") === "hoy" && fechaCX.getTime() !== hoy.getTime()) return false;
      if(f("filtroFecha") === "pendientes" && fechaCX < hoy) return false;
    }

    // Filtro de Fecha de Vencimiento de productos (desde/hasta): la orden
    // pasa si TIENE ALGÚN producto cuyo vencimiento cae en el rango pedido.
    const vencDesdeVal = f("filtroVencimientoDesde");
    const vencHastaVal = f("filtroVencimientoHasta");
    if(vencDesdeVal || vencHastaVal){
      const desdeDate = vencDesdeVal ? new Date(vencDesdeVal + "T00:00:00") : null;
      const hastaDate = vencHastaVal ? new Date(vencHastaVal + "T23:59:59") : null;

      const tieneProductoEnRango = (o.detalles || []).some(d => {
        const fechaVenc = parsearFechaDDMMYYYY(d.Vencimiento);
        if(!fechaVenc) return false;
        if(desdeDate && fechaVenc < desdeDate) return false;
        if(hastaDate && fechaVenc > hastaDate) return false;
        return true;
      });
      if(!tieneProductoEnRango) return false;
    }

    // Buscador Global
    if(texto){
      const detalleTexto = (o.detalles || []).map(d => `${d.Serie || ""} ${d.Lote || ""} ${d.Producto || ""} ${d.Remito || ""}`).join(" " );
      const combinado = `${o.Orden} ${o.Apellido} ${o.Nombre} ${o.Dni} ${o.ObraSocial} ${o.Institucion} ${detalleTexto}`.toLowerCase();
      if(!combinado.includes(texto)) return false;
    }

    return true;
  });

  indiceSeleccionado = -1;
    limpiarDetalleOrden();
  document.getElementById("selectAll").checked = false;
  seleccionados = new Set([...seleccionados].filter(id => filtradas.some(o => o.Orden === id)));
  renderLista();
   actualizarLabelsInformativos();

  // Si Modo Seba está abierto, lo refrescamos también (comparte los mismos filtros)
  const vistaModoSeba = document.getElementById("vistaModoSeba");
  if(vistaModoSeba && !vistaModoSeba.classList.contains("hidden")) renderModoSeba();
}

/* =========================
   LISTA
========================= */

const ICONS = {
  apross: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/><line x1="12" y1="8" x2="12" y2="14"/><line x1="9" y1="11" x2="15" y2="11"/></svg>`,
  calendar: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="18" rx="2"/><line x1="16" y1="2" x2="16" y2="6"/><line x1="8" y1="2" x2="8" y2="6"/><line x1="3" y1="10" x2="21" y2="10"/></svg>`,
  warning: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/><line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/></svg>`,
  medico: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/></svg>`,
  institucion: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="3" y1="21" x2="21" y2="21"/><path d="M5 21V7l7-4 7 4v14"/><line x1="9" y1="9" x2="9" y2="9.01"/><line x1="15" y1="9" x2="15" y2="9.01"/><line x1="9" y1="13" x2="9" y2="13.01"/><line x1="15" y1="13" x2="15" y2="13.01"/><line x1="9" y1="17" x2="9" y2="17.01"/><line x1="15" y1="17" x2="15" y2="17.01"/></svg>`,
  expediente: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/></svg>`,
  actividades: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="8" y1="6" x2="21" y2="6"/><line x1="8" y1="12" x2="21" y2="12"/><line x1="8" y1="18" x2="21" y2="18"/><line x1="3" y1="6" x2="3.01" y2="6"/><line x1="3" y1="12" x2="3.01" y2="12"/><line x1="3" y1="18" x2="3.01" y2="18"/></svg>`,
  producto: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z"/><polyline points="3.27 6.96 12 12.01 20.73 6.96"/><line x1="12" y1="22.08" x2="12" y2="12"/></svg>`,
  estrella: `<svg viewBox="0 0 24 24" fill="currentColor" stroke="currentColor" stroke-width="1"><polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"/></svg>`,
  link: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/></svg>`
};

function construirSubtituloFilaHTML(o){
  return `
    <span>DNI ${o.Dni || "-"}</span>
    ${o.ObraSocial ? `<span class="fila-sep">·</span><span>${o.ObraSocial}</span>` : ""}
    ${o.Prioridad ? `<span class="fila-sep">·</span><span>${o.Prioridad}</span>` : ""}
  `;
}

function renderLista(){

  const cont=document.getElementById("ordenesList");
  cont.innerHTML="";

  if(sortField){
    filtradas.sort((a,b)=>{

      let valA, valB;

      if(sortField === "Paciente"){
        valA = (a.Apellido + " " + a.Nombre).toLowerCase();
        valB = (b.Apellido + " " + b.Nombre).toLowerCase();
      }
     else if(sortField === "FechaCX"){
        const pA = (a.FechaCX || "01/01/1900").split("/");
        const pB = (b.FechaCX || "01/01/1900").split("/");
        valA = new Date(pA[2], pA[1]-1, pA[0]);
        valB = new Date(pB[2], pB[1]-1, pB[0]);
      }
      else if(sortField === "EstadoRecupero"){
        valA = ESTADOS_RECUPERO.findIndex(e => e.key === a.EstadoRecupero);
        valB = ESTADOS_RECUPERO.findIndex(e => e.key === b.EstadoRecupero);
      }
      else if(sortField === "Total"){
        valA = calcularTotalOrden(a);
        valB = calcularTotalOrden(b);
      }
      else{
        valA = (a[sortField] || "").toString().toLowerCase();
        valB = (b[sortField] || "").toString().toLowerCase();
      }

      if(valA < valB) return ordenAsc ? -1 : 1;
      if(valA > valB) return ordenAsc ? 1 : -1;
      return 0;
    });
  }

  document.getElementById("labelCantidadOrdenesTitulo").textContent = filtradas.length;

  filtradas.forEach((o, i) => {
    const fila = document.createElement("div");
    const esFav = esOrdenFavorita(o);
    fila.className = `fila ${esFav ? 'favorito' : ''}`;
    fila.dataset.orden = o.Orden;

    const estaChequeado = seleccionados.has(o.Orden) ? "checked" : "";

    fila.innerHTML = `
      <div class="fila-cabecera estado-bg-${o.EstadoRecupero}">
        <input type="checkbox" class="check-orden" data-id="${o.Orden}" ${estaChequeado}
               onclick="handleCheck(event, '${o.Orden}')">
        <span class="fila-orden-num-centrado">
          ${o.Orden}
          ${o.Devolucion === 'VERDADERO' ? `<span class="icono-devolucion-pendiente" title="Devolución pendiente">${ICONS.warning}</span>` : ""}
        </span>
        <span class="fila-secretaria-chip ${o.Secretaria ? '' : 'sin-asignar'}" title="Secretaría">${o.Secretaria || "Sin asignar"}</span>
      </div>
      <div class="fila-cuerpo">
        <div class="fila-paciente-linea">
          <span class="fila-paciente-inline">${o.Apellido} ${o.Nombre}</span>
          ${esFav ? `<span class="fila-estrella" title="Favorita">${ICONS.estrella}</span>` : ""}
        </div>
        <div class="fila-subtitulo">${construirSubtituloFilaHTML(o)}</div>
        <div class="fila-bottom-row">
          <div class="fila-semaforo-row">
            <span class="sf-item">CI <span class="semaforo-dot ${o.CI === 'VERDADERO' ? 'si' : 'no'}"></span></span>
            <span class="sf-item">FOJA <span class="semaforo-dot ${o.Foja === 'VERDADERO' ? 'si' : 'no'}"></span></span>
            <span class="sf-item">DEV <span class="semaforo-dot ${o.Devolucion === 'VERDADERO' ? 'dev-pendiente' : 'dev-ok'}"></span></span>
          </div>
          <span class="fila-fecha">${o.FechaCX || ""}</span>
        </div>
      </div>
    `;

    fila.onclick = (e) => {
      if (e.target.type !== 'checkbox') {
        indiceSeleccionado = i;
        actualizarSeleccion();
        document.getElementById("split").classList.add("detalle-abierto");
      }
    };

    cont.appendChild(fila);
  });

  // --- Tabla desktop (misma data, formato clásico) ---
  const contTabla = document.getElementById("ordenesTablaDesktop");
  contTabla.innerHTML = "";

  filtradas.forEach((o, i) => {
    const esFav = esOrdenFavorita(o);
    const tr = document.createElement("tr");
    tr.className = `recupero-${o.EstadoRecupero} ${esFav ? 'favorito' : ''}`;
    tr.dataset.ordenTabla = o.Orden;

    const estaChequeado = seleccionados.has(o.Orden) ? "checked" : "";

    tr.innerHTML = `
      <td class="celda-check"><input type="checkbox" class="check-orden" data-id="${o.Orden}" ${estaChequeado} onclick="handleCheck(event, '${o.Orden}')"></td>
      <td>${o.Orden}${o.Devolucion === 'VERDADERO' ? `<span class="icono-devolucion-pendiente" title="Devolución pendiente">${ICONS.warning}</span>` : ""}</td>
      <td>${o.Apellido || ""}</td>
      <td>${o.Nombre || ""}</td>
      <td>${o.Dni || "-"}</td>
      <td>${o.ObraSocial || ""}</td>
      <td>${o.Expediente || "-"}</td>
      <td>${o.FechaCX || ""}</td>
      <td>${o.Institucion || ""}</td>
      <td class="celda-dot"><span class="semaforo-dot ${o.CI === 'VERDADERO' ? 'si' : 'no'}"></span></td>
      <td class="celda-dot"><span class="semaforo-dot ${o.Foja === 'VERDADERO' ? 'si' : 'no'}"></span></td>
      <td class="celda-dot"><span class="semaforo-dot ${o.Devolucion === 'VERDADERO' ? 'dev-pendiente' : 'dev-ok'}"></span></td>
      <td>${o.Prioridad || ""}</td>
      <td onclick="event.stopPropagation()"><select class="select-secretaria select-secretaria-tabla" data-id="${o.Orden}" onchange="manejarCambioSecretariaSelect(this, this.dataset.id)">${opcionesSecretariaHTML(o.Secretaria)}</select></td>
      <td>${formatearTotal(calcularTotalOrden(o))}</td>
    `;

    tr.onclick = (e) => {
      if (e.target.type !== 'checkbox') {
        indiceSeleccionado = i;
        actualizarSeleccion();
      }
    };

    contTabla.appendChild(tr);
  });
}
/** Convierte una fecha en formato DD/MM/YYYY (como vienen los vencimientos) a un objeto Date. */
function parsearFechaDDMMYYYY(str){
  if(!str) return null;
  const partes = str.toString().split("/");
  if(partes.length !== 3) return null;
  const [d, m, y] = partes.map(Number);
  if(!d || !m || !y) return null;
  return new Date(y, m - 1, d);
}

/** Suma el Total de todos los productos de una orden. */
function calcularTotalOrden(o){
  return (o.detalles || []).reduce((acc, d) => acc + (parseFloat(d.Total) || 0), 0);
}

/** Formatea el Total (columna nueva de Odoo) como moneda argentina. */
function formatearTotal(valor){
  if(valor === undefined || valor === null || valor === "") return "-";
  const num = Number(valor);
  if(isNaN(num)) return valor;
  return "$" + num.toLocaleString("es-AR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

/** Saca lo que está entre corchetes del nombre del producto (ej. "[H749...] Synergy Shield" -> "Synergy Shield"). */
function quitarCorchetes(texto){
  return (texto || "").replace(/\[[^\]]*\]/g, "").trim();
}

/** Acorta el N° de Remito sacando ceros a la izquierda y el prefijo de letras (ej. "R0008-00051619" -> "8-51619"), para que ocupe menos lugar en la tarjeta de producto. */
function formatearRemitoCorto(remito){
  if(!remito) return "-";
  return remito.toString()
    .split("-")
    .map(seg => seg.replace(/^[A-Za-z]*0*/, "") || "0")
    .join("-");
}

/**
 * Abre la orden en Odoo y le pide al userscript "Recupero TH" (Tampermonkey,
 * ver /odoo-recupero-th.user.js) que active solo los botones que faltan
 * (Certificado de Implante y/o Foja Quirúrgica). Odoo no tiene API para
 * nosotros: el script corre DENTRO de la pestaña de Odoo, con tu sesión.
 */
/** Aviso chico, no bloqueante (reemplaza al cartel de confirmación). */
function toastRecupero(texto, tipo){
  let cont = document.getElementById("toastRecupero");
  if(!cont){
    cont = document.createElement("div");
    cont.id = "toastRecupero";
    document.body.appendChild(cont);
  }
  const t = document.createElement("div");
  t.className = `toast-recupero ${tipo || ""}`;
  t.textContent = texto;
  cont.appendChild(t);
  setTimeout(() => t.classList.add("saliendo"), tipo === "error" ? 6000 : 2500);
  setTimeout(() => t.remove(), tipo === "error" ? 6400 : 2900);
  return t;
}

/* --- Comunicación con el userscript de Tampermonkey (corre en esta misma página) --- */
const _pendientesOdoo = {};
let _reqOdooSeq = 0;
window.addEventListener("message", (ev) => {
  const m = ev.data;
  if(!m || ev.origin !== window.location.origin) return;
  const pend = _pendientesOdoo[m.reqId];
  if(!pend) return;
  if(m.tipo === "recuperoTH:recibido") pend.recibido();
  else if(m.tipo === "recuperoTH:resultado"){ pend.terminar(m); delete _pendientesOdoo[m.reqId]; }
});

function pedirActivacionOdoo(odooId, cual){
  return pedirAlScript({ tipo: "recuperoTH:activar", id: odooId, claves: [cual] });
}

function pedirAlScript(mensaje){
  return new Promise(resolve => {
    const reqId = ++_reqOdooSeq;
    let timer = null;
    const terminar = (r) => { clearTimeout(timer); resolve(r); };
    // 1) Si el script ni siquiera confirma que recibió el pedido en 2,5 s → no está instalado/activo.
    timer = setTimeout(() => { delete _pendientesOdoo[reqId]; resolve({ sinRespuesta: true }); }, 2500);
    // 2) Si confirmó, le damos hasta 25 s para hablar con Odoo (por si Tampermonkey pide un permiso).
    const recibido = () => {
      clearTimeout(timer);
      timer = setTimeout(() => { delete _pendientesOdoo[reqId]; resolve({ ok: false, error: "Odoo no respondió a tiempo (¿Tampermonkey pidió permiso para conectarse a technohealth.odoo.com?)" }); }, 25000);
    };
    _pendientesOdoo[reqId] = { recibido, terminar };
    window.postMessage(Object.assign({ reqId }, mensaje), "*");
  });
}

/** Repinta los puntos C/F de la orden en la lista (tabla desktop y card) sin recargar nada. */
function repintarPuntosCIFoja(o){
  const clase = v => `semaforo-dot ${v === "VERDADERO" ? "si" : "no"}`;
  const tr = document.querySelector(`tr[data-orden-tabla="${CSS.escape(o.Orden)}"]`);
  if(tr){
    const dots = tr.querySelectorAll(".celda-dot .semaforo-dot");
    if(dots[0]) dots[0].className = clase(o.CI);
    if(dots[1]) dots[1].className = clase(o.Foja);
  }
  const card = document.querySelector(`.fila[data-orden="${CSS.escape(o.Orden)}"]`);
  if(card){
    const items = card.querySelectorAll(".sf-item .semaforo-dot");
    if(items[0]) items[0].className = clase(o.CI);
    if(items[1]) items[1].className = clase(o.Foja);
  }
}

const _enCursoOdoo = new Set();

/**
 * Activa CI o Foja en Odoo EN SEGUNDO PLANO: sin mensaje de confirmación y
 * sin abrir pestañas. Si el userscript no responde, cae al método anterior
 * (abrir la orden en una pestaña con ?auto=...).
 */
async function marcarEnOdoo(event, ordenId, cual){
  event.stopPropagation();
  const o = buscarOrdenPorId(ordenId);
  if(!o) return;

  const nombre = cual === "ci" ? "Certificado de Implante" : "Foja Quirúrgica";
  const yaOk = cual === "ci" ? o.CI === "VERDADERO" : o.Foja === "VERDADERO";
  if(yaOk){ toastRecupero(`${ordenId}: ${nombre} ya está activado`, ""); return; }

  const clave = `${ordenId}|${cual}`;
  if(_enCursoOdoo.has(clave)) return;

  const numeroOrden = parseInt((ordenId || "").replace(/\D/g, ""), 10);
  const odooId = numeroOrden - ODOO_ID_OFFSET;
  if(Number.isNaN(numeroOrden) || odooId <= 0) return;

  _enCursoOdoo.add(clave);
  const aviso = toastRecupero(`${ordenId}: activando ${nombre}…`, "");
  const r = await pedirActivacionOdoo(odooId, cual);
  _enCursoOdoo.delete(clave);
  aviso.remove();

  if(r.ok){
    if(cual === "ci") o.CI = "VERDADERO"; else o.Foja = "VERDADERO";
    repintarPuntosCIFoja(o);
    if(indiceSeleccionado >= 0 && filtradas[indiceSeleccionado] && filtradas[indiceSeleccionado].Orden === ordenId) mostrar(o);
    toastRecupero(`${ordenId}: ${nombre} activado en Odoo ✔`, "ok");
  }else if(r.sinRespuesta){
    // Plan B: el script de segundo plano no contestó → pestaña (el script de Odoo lo activa ahí)
    toastRecupero("Sin respuesta del script: abriendo Odoo en una pestaña…", "error");
    window.open(`${ODOO_BASE_URL}/${odooId}?auto=${cual}`, "_blank", "noopener,noreferrer");
  }else{
    toastRecupero(`${ordenId}: no se pudo activar — ${r.error || "error desconocido"}`, "error");
  }
}

/* ---------- Nueva actividad en Odoo (vence a 5 días, asignada a Gastón) ---------- */
const DIAS_VENCIMIENTO_ACTIVIDAD = 5;
const CLAVE_ULTIMO_RESUMEN = "recuperoTH_ultimoResumenActividad";

function fechaISOLocal(d){
  const p2 = n => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p2(d.getMonth()+1)}-${p2(d.getDate())}`;
}

function cerrarPopoverActividad(){
  const el = document.getElementById("popoverActividad");
  if(el) el.remove();
}

/** Muestra un cuadrito con el resumen (opcional) y un botón Crear. Enter = crear, Esc = cerrar. */
function abrirActividadOdoo(event, ordenId){
  event.stopPropagation();
  cerrarPopoverActividad();

  let ultimo = "";
  try{ ultimo = localStorage.getItem(CLAVE_ULTIMO_RESUMEN) || ""; }catch(e){}

  const pop = document.createElement("div");
  pop.id = "popoverActividad";
  pop.innerHTML = `
    <label>Nueva actividad en ${ordenId} <small>(vence en ${DIAS_VENCIMIENTO_ACTIVIDAD} días · Gastón Palomeque)</small></label>
    <input type="text" id="inputResumenActividad" maxlength="200" placeholder="Resumen (opcional)">
    <div class="popover-actividad-acciones">
      <button type="button" class="btn-cancelar-act">Cancelar</button>
      <button type="button" class="btn-crear-act">Crear actividad</button>
    </div>`;
  document.body.appendChild(pop);

  const r = event.currentTarget.getBoundingClientRect();
  pop.style.top = `${Math.min(r.bottom + 8, window.innerHeight - 170)}px`;
  pop.style.left = `${Math.max(8, Math.min(r.left - 120, window.innerWidth - 340))}px`;

  const input = pop.querySelector("#inputResumenActividad");
  input.value = ultimo;
  input.focus(); input.select();

  const crear = () => { const txt = input.value.trim(); cerrarPopoverActividad(); crearActividadOdoo(ordenId, txt); };
  pop.querySelector(".btn-crear-act").onclick = crear;
  pop.querySelector(".btn-cancelar-act").onclick = cerrarPopoverActividad;
  input.addEventListener("keydown", e => {
    if(e.key === "Enter"){ e.preventDefault(); crear(); }
    else if(e.key === "Escape"){ cerrarPopoverActividad(); }
  });
  pop.addEventListener("click", e => e.stopPropagation());
  setTimeout(() => document.addEventListener("click", cerrarPopoverActividad, { once: true }), 0);
}

async function crearActividadOdoo(ordenId, resumen){
  const numeroOrden = parseInt((ordenId || "").replace(/\D/g, ""), 10);
  const odooId = numeroOrden - ODOO_ID_OFFSET;
  if(Number.isNaN(numeroOrden) || odooId <= 0) return;

  const clave = `${ordenId}|actividad`;
  if(_enCursoOdoo.has(clave)) return;
  _enCursoOdoo.add(clave);

  try{ localStorage.setItem(CLAVE_ULTIMO_RESUMEN, resumen || ""); }catch(e){}

  const hoy = new Date();
  const vence = new Date(hoy); vence.setDate(vence.getDate() + DIAS_VENCIMIENTO_ACTIVIDAD);

  const aviso = toastRecupero(`${ordenId}: creando actividad…`, "");
  const r = await pedirAlScript({
    tipo: "recuperoTH:actividad", id: odooId, resumen,
    planDate: fechaISOLocal(hoy), vence: fechaISOLocal(vence)
  });
  _enCursoOdoo.delete(clave);
  aviso.remove();

  if(r.ok){
    const [y, m, d] = r.vence.split("-");
    toastRecupero(`${ordenId}: actividad creada — vence ${d}/${m}/${y} ✔`, "ok");
  }else if(r.sinRespuesta){
    toastRecupero("El script de Tampermonkey no responde: no se creó la actividad (¿está instalado y activo en este navegador?)", "error");
  }else{
    toastRecupero(`${ordenId}: no se pudo crear la actividad — ${r.error || "error desconocido"}`, "error");
  }
}

function abrirOrdenOdoo(event, orden) {
  event.stopPropagation();

  const numeroOrden = parseInt((orden || "").replace(/\D/g, ""), 10);
  if (Number.isNaN(numeroOrden)) return;

  const odooId = numeroOrden - ODOO_ID_OFFSET;
  if (odooId <= 0) return;

  const url = `${ODOO_BASE_URL}/${odooId}`;
  window.open(url, "_blank", "noopener,noreferrer");
}

/* =========================
   RECUPERO - CICLO DE ESTADO
========================= */

/**
 * Calcula el Estado de Recupero de una orden según el coloreo de sus
 * productos (ninguno pintado = "no_pedido", todos pintados = "completo",
 * mezcla de pintados y en blanco = "faltan"). Ya no se asigna a mano.
 */
function calcularEstadoRecuperoAutomatico(ordenId, detalles){
  if(!detalles || !detalles.length) return "no_pedido";

  const historialProducto = cargarHistorialProducto();
  let cantidadConColor = 0;

  const claves = construirClavesProductosOrden(ordenId, detalles);
  claves.forEach(clave => {
    if(historialProducto[clave]) cantidadConColor++;
  });

  if(cantidadConColor === 0) return "no_pedido";
  if(cantidadConColor === detalles.length) return "completo";
  return "faltan";
}

/**
 * Recalcula y aplica el Estado de Recupero automático de una orden:
 * actualiza la orden en memoria, la fila visible en la lista, el chip
 * del detalle si está abierto, y lo sincroniza a Firebase.
 */
function recalcularEstadoOrden(ordenId){
  const orden = buscarOrdenPorId(ordenId);
  if(!orden) return;

  const nuevoEstado = calcularEstadoRecuperoAutomatico(ordenId, orden.detalles);
  if(nuevoEstado === orden.EstadoRecupero) return; // sin cambios, no hace falta tocar nada

  aplicarCambioEstado(ordenId, nuevoEstado, { publicarRemoto: true });
}

/* =========================
   SELECCION
========================= */



function actualizarSeleccion() {
    const filas = document.querySelectorAll(".fila");
    
    // Limitar el índice para que no se salga de los bordes
    if (indiceSeleccionado < 0) indiceSeleccionado = 0;
    if (indiceSeleccionado >= filas.length) indiceSeleccionado = filas.length - 1;

    filas.forEach(f => f.classList.remove("active"));

    const fila = filas[indiceSeleccionado];
    if (!fila) return;

    fila.classList.add("active");
    mostrar(filtradas[indiceSeleccionado]);

    // --- SCROLL SINCRONIZADO ---
    const contenedor = document.getElementById("ordenesList");
    
    // Calculamos las posiciones
    const filaTop = fila.offsetTop;
    const filaBottom = filaTop + fila.offsetHeight;
    const contTop = contenedor.scrollTop;
    const contBottom = contTop + contenedor.offsetHeight;

    // Si la fila está arriba de lo visible, scrolleamos hacia arriba
    if (filaTop < contTop) {
        contenedor.scrollTop = filaTop;
    } 
    // Si la fila está abajo de lo visible, scrolleamos hacia abajo
    else if (filaBottom > contBottom) {
        contenedor.scrollTop = filaBottom - contenedor.offsetHeight;
    }
}

/* =========================
   DETALLE
========================= */

function mostrar(o){
  document.getElementById("detalleVacio").classList.add("hidden");
  document.getElementById("detalleContenido").classList.remove("hidden");

  // 1. Header: N° Orden - Paciente (misma línea) + badges C/F/D + link a Odoo
  document.getElementById("cabeceraOrdenNum").textContent = o.Orden;
  document.getElementById("cabeceraPaciente").textContent = `${o.Apellido} ${o.Nombre}`;

  document.getElementById("cabeceraBadges").innerHTML = `
    <span class="badge-semaforo ${o.CI === 'VERDADERO' ? 'si' : 'no'}" title="Certificado de Implante: ${o.CI === 'VERDADERO' ? 'OK' : 'Falta'}">C</span>
    <span class="badge-semaforo ${o.Foja === 'VERDADERO' ? 'si' : 'no'}" title="Foja Quirúrgica: ${o.Foja === 'VERDADERO' ? 'OK' : 'Falta'}">F</span>
    <span class="badge-semaforo ${o.Devolucion === 'VERDADERO' ? 'dev-pendiente' : 'dev-ok'}" title="Devolución: ${o.Devolucion === 'VERDADERO' ? 'Pendiente' : 'OK'}">D</span>
    <button class="btn-odoo-auto" onclick="marcarEnOdoo(event, '${o.Orden}', 'ci')" title="Activa el Certificado de Implante en Odoo (segundo plano, requiere Tampermonkey)">⚡ CI</button>
    <button class="btn-odoo-auto" onclick="marcarEnOdoo(event, '${o.Orden}', 'foja')" title="Activa la Foja Quirúrgica en Odoo (segundo plano, requiere Tampermonkey)">⚡ Foja</button>
    <button class="btn-odoo-auto" onclick="abrirActividadOdoo(event, '${o.Orden}')" title="Crea una actividad en Odoo (vence en 5 días, asignada a Gastón Palomeque)">📅 Actividad</button>
    <button class="btn-odoo-link" onclick="abrirOrdenOdoo(event, '${o.Orden}')" title="Abrir en Odoo">${ICONS.link}</button>
  `;

  // 2. Subtítulo: Dni, Expte, Fecha CX, Médico, Solicitante, Hospital (misma línea)
  document.getElementById("cabeceraSubtitulo").innerHTML = `
    <span>DNI ${o.Dni || "-"}</span>
    <span class="detalle-sub-sep">·</span>
    <span>Expte ${o.Expediente || "-"}</span>
    <span class="detalle-sub-sep">·</span>
    <span>${o.FechaCX || "-"}</span>
    <span class="detalle-sub-sep">·</span>
    <span>${o.Medico || "-"}</span>
    <span class="detalle-sub-sep">·</span>
    <span>${o.MedicoSolicitante || "-"}</span>
    <span class="detalle-sub-sep">·</span>
    <span>${o.Institucion || "-"}</span>
  `;


  // Actividades, en una sola línea para ahorrar alto
  document.getElementById("cabeceraActividades").innerHTML = `
    <span class="campo-icon">${ICONS.actividades}</span>
    <b>Actividades:</b>
    <span class="actividades-valor">${o.Actividades || "-"}</span>
  `;

  // 4. Secretaría (editable) + Recupero (automático, solo lectura)
  const selSecretaria = document.getElementById("selectSecretariaDetalle");
  selSecretaria.className = "select-secretaria select-quick";
  selSecretaria.dataset.id = o.Orden;
  selSecretaria.innerHTML = opcionesSecretariaHTML(o.Secretaria);
  selSecretaria.onchange = function(){ manejarCambioSecretariaSelect(this, o.Orden); };

  const chipRecupero = document.getElementById("chipRecuperoDetalle");
  chipRecupero.className = `chip-recupero-detalle estado-${o.EstadoRecupero}`;
  chipRecupero.textContent = labelEstadoRecupero(o.EstadoRecupero);
  chipRecupero.title = "Se calcula solo según el coloreo del detalle de productos";

  // 5. Detalle de productos (tarjetas, clickeables para Sticker/Devolver)
  document.getElementById("cantidadProductosDetalle").textContent = o.detalles.length;
  const cont = document.getElementById("detalleProductos");
  cont.innerHTML = "";

  const historialProducto = cargarHistorialProducto();
  const clavesProductos = construirClavesProductosOrden(o.Orden, o.detalles);

  o.detalles.forEach((d, i)=>{
    const clave = clavesProductos[i];
    const estadoActual = historialProducto[clave] || "";
    const div = document.createElement("div");
    div.className = `fila-producto ${claseFilaProducto(estadoActual)}`;
    div.dataset.claveProducto = clave;
    div.title = "Click para marcar: Usado con Sticker → Para Devolver → Ninguno";
    div.onclick = (e) => cicloEstadoProducto(e, clave);
    div.innerHTML = `
      <span class="producto-icon">${ICONS.producto}</span>
      <div class="producto-info">
        <div class="producto-nombre">${quitarCorchetes(d.Producto)}</div>
        <div class="producto-campos">
          <span class="producto-campo"><b>Remito</b><span>${formatearRemitoCorto(d.Remito)}</span></span>
          <span class="producto-campo"><b>Fecha Remito</b><span>${d.FechaR || "-"}</span></span>
          <span class="producto-campo"><b>Q</b><span>${d.Q || "-"}</span></span>
          <span class="producto-campo"><b>Lote</b><span>${d.Lote || "-"}</span></span>
          <span class="producto-campo"><b>Serie</b><span>${d.Serie || "-"}</span></span>
          <span class="producto-campo"><b>Vence</b><span>${d.Vencimiento || "-"}</span></span>
          <span class="producto-campo"><b>Total</b><span>${formatearTotal(d.Total)}</span></span>
        </div>
      </div>
    `;
    cont.appendChild(div);
  });

  // --- Tabla desktop de productos (misma data, formato clásico) ---
  const contTabla = document.getElementById("detalleProductosTablaDesktop");
  contTabla.innerHTML = "";

  o.detalles.forEach((d, i)=>{
    const clave = clavesProductos[i];
    const estadoActual = historialProducto[clave] || "";
    const tr = document.createElement("tr");
    tr.className = claseFilaProducto(estadoActual);
    tr.dataset.claveProductoTabla = clave;
    tr.title = "Click para marcar: Usado con Sticker → Para Devolver → Ninguno";
    tr.onclick = (e) => cicloEstadoProducto(e, clave);
    tr.innerHTML = `
      <td>${formatearRemitoCorto(d.Remito)}</td>
      <td>${d.FechaR || "-"}</td>
      <td>${quitarCorchetes(d.Producto)}</td>
      <td>${d.Q || "-"}</td>
      <td>${d.Lote || "-"}</td>
      <td>${d.Serie || "-"}</td>
      <td>${d.Vencimiento || "-"}</td>
      <td>${formatearTotal(d.Total)}</td>
    `;
    contTabla.appendChild(tr);
  });
}

/* =========================
   TAGS
========================= */

function boolTag(val, tipo="normal"){
  const v = (val || "").toUpperCase();

  if(v === "VERDADERO"){
    if(tipo === "dev") return `<span class="tag dev">SI</span>`; // Naranja
    return `<span class="tag si">SI</span>`; // Verde
  }

  if(v === "FALSO") {
    // Si la devolución es NO, ahora usamos el estilo verde (si)
    if(tipo === "dev") return `<span class="tag si">NO</span>`; 
    return `<span class="tag no">NO</span>`; // Rojo para los demás
  }

  return "";
}
/* =========================
   INSTITUCIONES
========================= */

function cargarInstituciones() {
    const input = document.getElementById("filtroInstitucion");
    const lista = document.getElementById("listaInstituciones");

    const valores = [...new Set(ordenes.map(o => o.Institucion).filter(Boolean))];

    const renderInstituciones = (texto = "") => {
        const textoNormalizado = texto.toLowerCase().trim();
        const filtrados = textoNormalizado
            ? valores.filter(v => v.toLowerCase().includes(textoNormalizado))
            : valores;

        lista.innerHTML = filtrados
            .slice(0, 50)
            .map(v => `<div class="item-inst">${v}</div>`)
            .join("");
    };
      input.oninput = () => {
        renderInstituciones(input.value);
    };

    input.onfocus = () => renderInstituciones(input.value);
    input.onclick = () => renderInstituciones(input.value);
    // Al hacer clic en un ítem
    lista.onclick = e => {
        if (e.target.classList.contains("item-inst")) {
            input.value = e.target.textContent;
            lista.innerHTML = ""; // Oculta la lista al seleccionar
            aplicarFiltros();
        }
    };

    // Cerrar con la tecla Escape mientras se escribe en el input
    input.onkeydown = e => {
        if (e.key === "Escape") {
            lista.innerHTML = "";
            input.blur(); // Quita el foco del input
        }
    };
}

/* =========================
   SORT
========================= */

function sortBy(field){

  if(sortField === field){
    ordenAsc = !ordenAsc;
  } else {
    sortField = field;
    ordenAsc = true;
  }

  document.querySelectorAll(".tabla-desktop-ordenes thead th").forEach(s=>{
    s.classList.remove("active","asc","desc");
  });

  document.querySelectorAll(".tabla-desktop-ordenes thead th").forEach(h=>{
    const onclick = h.getAttribute("onclick") || "";
    if(onclick.includes(`'${field}'`)){
      h.classList.add("active");
      h.classList.add(ordenAsc ? "asc" : "desc");
    }
  });

  renderLista();
}

/** La tabla desktop usa el mismo estado de orden que la lista de tarjetas. */
function sortByDesktop(field){
  sortBy(field);
}

/* =========================
   UI HELPERS (NUEVO)
========================= */

function configurarPlaceholders() {
    const buscadorGlobal = document.getElementById("buscadorGlobal");
    
    // Estos son los campos que definiste en tu función aplicarFiltros()
    const camposPermitidos = ["Orden", "Apellido", "Nombre", "DNI", "Obra Social", "Institución", "N° de Serie", "Lote", "Nombre del Producto", "N° de Remito"];
    
    // Unimos los campos con una coma y los ponemos en el placeholder
    buscadorGlobal.placeholder = "Buscar por: " + camposPermitidos.join(", ") + "...";
}

// Llamamos a la función al cargar el script
configurarPlaceholders();

function leerExcel(file){

  const reader = new FileReader();

  reader.onload = function(e){

    const data = new Uint8Array(e.target.result);
    const workbook = XLSX.read(data, {type: "array"});

    const sheet = workbook.Sheets[workbook.SheetNames[0]];

    // Convertimos a array plano
    let json = XLSX.utils.sheet_to_json(sheet, {header:1});
   
    // 🔥 acá entra tu magia
    const procesado = preProcesarExcel(json);
     
   // 👇 EXPORTAR DEBUG
   //exportarCSV(procesado);
     
    // Convertimos a CSV
    const csv = Papa.unparse(procesado, {
      delimiter: ";"
    });

    // Volvemos a tu flujo actual.
    Papa.parse(csv,{
      header:true,
      delimiter:";",
      skipEmptyLines:true,
      complete: res=>procesar(res.data)
    });

  };

  reader.readAsArrayBuffer(file);
}

/* ... resto del código anterior ... */

function preProcesarExcel(rows) {
    if (rows.length < 2) return [];

    const datosCrudos = rows.slice(1); 
    let resultadoIntermedio = [];
    let ref = {};
    let filaProductoActual = null; // última fila de producto real, para pegarle las filas de "continuación"

    // Une los tokens (separados por coma) de varias celdas en una sola lista plana.
    const acumularTokens = (listaExistente, celda) => {
        if (celda === undefined || celda === null || celda.toString().trim() === "") return listaExistente;
        const tokens = celda.toString().split(",").map(t => t.trim()).filter(Boolean);
        return listaExistente.concat(tokens);
    };

    datosCrudos.forEach((r) => {
        if (r[0] && r[0].toString().trim() !== "") {
            ref = {
                Orden: r[0], 
                Apellido: r[3], 
                Nombre: r[4], 
                Dni: r[5],
                ObraSocial: r[6], 
                FechaCX: r[7], 
                Vendedor: r[12],
                Medico: r[13], 
                MedicoSolicitante: r[14], 
                Foja: r[15],
                Certificado: r[16], 
                Actividades: r[17], 
                Direccion: r[18],
                Ciudad: r[19], 
                Expediente: r[21], 
                Favorito: r[22],
                Devolucion: r[23], 
                Prioridad: r[24]
            };
        }

        const tieneProducto = r[8] && r[8].toString().trim() !== "";

        // 🔴 FILA DE "CONTINUACIÓN": Odoo a veces agrega una fila aparte, sin
        // Producto, solo para sumar más Lote/Serie/Vencimiento (o el Remito
        // que faltaba) a la línea anterior. Antes esto se perdía sin más.
        // Ahora lo acumulamos en la fila de producto a la que pertenece.
        if (!tieneProducto && filaProductoActual && (r[10] || r[11] || r[20] || r[1])) {
            filaProductoActual._loteTokens = acumularTokens(filaProductoActual._loteTokens, r[10]);
            filaProductoActual._serieTokens = acumularTokens(filaProductoActual._serieTokens, r[11]);
            filaProductoActual._vencTokens = acumularTokens(filaProductoActual._vencTokens, r[20]);
            // El Remito es un solo dato (no una lista de tokens): si la fila
            // de producto no lo tenía, lo completamos con el de la continuación.
            if (!filaProductoActual.Remito && r[1]) filaProductoActual.Remito = r[1];
            return;
        }

        let fila = {
            Orden: (r[0] || ref.Orden || "").toString().trim(),
            Remito: r[1],
            FechaR: formatFecha(r[2]),
            Apellido: r[3] || ref.Apellido,
            Nombre: r[4] || ref.Nombre,
            Dni: r[5] || ref.Dni,
            ObraSocial: normalizarOS_VBA(r[6] || ref.ObraSocial),
            FechaCX: formatFecha(r[7] || ref.FechaCX),
            Producto: r[8],
            Q: r[9], 
            Vendedor: r[12] || ref.Vendedor,
            Medico: r[13] || ref.Medico,
            MedicoSolicitante: r[14] || ref.MedicoSolicitante,
            // 🔴 APLICAMOS LA FUNCIÓN bool() AQUÍ PARA NORMALIZAR A VERDADERO/FALSO
            Foja: bool(r[15] || ref.Foja),
            CI: bool(r[16] || ref.Certificado),
            Devolucion: bool(r[23] || ref.Devolucion),
            
            Actividades: r[17] || ref.Actividades,
            Institucion: r[18] || ref.Direccion,
            Ciudad: r[19] || ref.Ciudad,
            Expediente: r[21] || ref.Expediente,
            Favorito: r[22] || ref.Favorito,
            Prioridad: r[24] || ref.Prioridad,
            Total: r[25],
            Column1: "",
            // Tokens crudos (separados por coma) de esta fila, listos para
            // sumarles los de eventuales filas de continuación de abajo.
            _loteTokens: acumularTokens([], r[10]),
            _serieTokens: acumularTokens([], r[11]),
            _vencTokens: acumularTokens([], r[20])
        };

        // Lógica de cantidad Q
        if (!fila.Q || fila.Q == 0 || fila.Q.toString().trim() === "") {
            if (!isNaN(fila.Prioridad) && Number(fila.Prioridad) !== 0) {
                fila.Q = fila.Prioridad;
            }
        }

        resultadoIntermedio.push(fila);
        if (tieneProducto) filaProductoActual = fila;
    });

    /**
     * Interpreta un token de Serie/Lote según la regla confirmada:
     * - Si trae un guión → producto serializado, formato "SERIE-LOTE".
     * - Si no trae guión → producto no serializado, el valor ES el Lote.
     */
    const interpretarToken = (token) => {
        if (!token) return { serie: "", lote: "" };
        if (token.includes("-")) {
            const partes = token.split("-");
            return { serie: partes[0].trim(), lote: partes.slice(1).join("-").trim() };
        }
        return { serie: "", lote: token.trim() };
    };

    // 🔴 DESGLOSE POR UNIDAD: cada línea con Cantidad > 0 se separa en una
    // fila por unidad física (Q=1 cada una), repartiendo los tokens de
    // Serie/Lote/Vencimiento juntados arriba. Las líneas con Cantidad 0
    // (filas de servicio/logística) se dejan como estaban, sin desglosar.
    let resultadoDesglosado = [];
    resultadoIntermedio.forEach(f => {
        const cantidad = Number(f.Q) || 0;
        const serieTokens = f._serieTokens || [];
        const loteTokens = f._loteTokens || [];
        const vencTokens = f._vencTokens || [];
        const tokensBase = serieTokens.length ? serieTokens : loteTokens;

        const base = {
            Orden: f.Orden, Remito: f.Remito, FechaR: f.FechaR, Apellido: f.Apellido,
            Nombre: f.Nombre, Dni: f.Dni, ObraSocial: f.ObraSocial, FechaCX: f.FechaCX,
            Producto: f.Producto, Vendedor: f.Vendedor, Medico: f.Medico,
            MedicoSolicitante: f.MedicoSolicitante, Foja: f.Foja, CI: f.CI,
            Devolucion: f.Devolucion, Actividades: f.Actividades, Institucion: f.Institucion,
            Ciudad: f.Ciudad, Expediente: f.Expediente, Favorito: f.Favorito,
            Prioridad: f.Prioridad, Total: f.Total, Column1: ""
        };

        if (cantidad <= 0) {
            // Sin desglosar: se comporta igual que antes (una sola fila,
            // Q tal cual venía, Lote/Serie del primer token si hay).
            const { serie, lote } = interpretarToken(tokensBase[0]);
            resultadoDesglosado.push({
                ...base, Q: f.Q, Lote: lote, Serie: serie, Vencimiento: formatFecha(vencTokens[0])
            });
            return;
        }

        // 🔴 FIX: contamos por tokens ÚNICOS, no por cantidad total de tokens.
        // A veces una fila de "continuación" repite el MISMO Lote/Serie que ya
        // tenía la fila principal, solo para completar un dato que faltaba
        // (ej. el Remito). Si contáramos ese token repetido como una unidad
        // más, se duplicaba el producto sin que hubiera una unidad extra real.
        const tokensUnicos = [...new Set(tokensBase)];
        const unidades = Math.max(cantidad, tokensUnicos.length);
        for (let i = 0; i < unidades; i++) {
            const token = tokensBase.length ? (tokensBase[i] || tokensBase[tokensBase.length - 1]) : "";
            const { serie, lote } = interpretarToken(token);
            const vencToken = vencTokens.length ? (vencTokens[i] || vencTokens[vencTokens.length - 1]) : undefined;

            const totalUnidad = (f.Total !== undefined && f.Total !== null && f.Total !== "")
                ? Math.round((Number(f.Total) / unidades) * 100) / 100
                : f.Total;

            resultadoDesglosado.push({
                ...base, Q: 1, Lote: lote, Serie: serie, Vencimiento: formatFecha(vencToken), Total: totalUnidad
            });
        }
    });

    // Agrupamiento por Orden (igual que antes, ahora sobre el resultado ya desglosado)
    const grupos = {};
    resultadoDesglosado.forEach(f => {
        if (!grupos[f.Orden]) grupos[f.Orden] = [];
        grupos[f.Orden].push(f);
    });

    let resultadoFinal = [];
    Object.values(grupos).forEach(bloque => {
        const tieneCantidadValida = bloque.some(f => !isNaN(f.Q) && Number(f.Q) > 0);
        if (tieneCantidadValida) {
            bloque.forEach(f => { 
                if (f.Q && Number(f.Q) > 0) resultadoFinal.push(f); 
            });
        } else {
            resultadoFinal.push(bloque[0]);
        }
    });

    return resultadoFinal;
}

/* ... resto del archivo app.js ... */

function bool(v) {
    if (!v) return "FALSO";
    let s = v.toString().toUpperCase().trim();
    if (s === "VERDADERO" || s === "SI" || s === "1" || s === "TRUE") return "VERDADERO";
    return "FALSO";
}

function formatFecha(v){
  if(!v) return "";

  if(typeof v === "number"){
    const fecha = XLSX.SSF.parse_date_code(v);
    return `${pad(fecha.d)}/${pad(fecha.m)}/${fecha.y}`;
  }

  // 🔴 FIX: `new Date("03/12/2026")` en JavaScript lo lee como MES/DÍA
  // (12 de marzo), no DÍA/MES. Los textos con barras los interpretamos
  // nosotros como DD/MM/YYYY (formato argentino), y solo si el 2do número
  // es mayor a 12 (imposible como mes) lo damos vuelta como MM/DD.
  if(v instanceof Date){
    return `${pad(v.getDate())}/${pad(v.getMonth()+1)}/${v.getFullYear()}`;
  }

  const txt = v.toString().trim();

  let m = txt.match(/^(\d{1,2})[\/\-.](\d{1,2})[\/\-.](\d{4})(?:\D.*)?$/);
  if(m){
    let dia = Number(m[1]), mes = Number(m[2]);
    if(mes > 12 && dia <= 12){ [dia, mes] = [mes, dia]; }
    return `${pad(dia)}/${pad(mes)}/${m[3]}`;
  }

  // ISO (YYYY-MM-DD[...]): se arma a mano para evitar corrimientos por zona horaria
  m = txt.match(/^(\d{4})-(\d{1,2})-(\d{1,2})(?:\D.*)?$/);
  if(m){
    return `${pad(Number(m[3]))}/${pad(Number(m[2]))}/${m[1]}`;
  }

  return txt;
}

function pad(n){
  return n.toString().padStart(2,"0");
}

function normalizarOS_VBA(val) {
    if (!val) return "";
    let texto = val.toString().toUpperCase().trim();

    // Lógica BSC
    if (texto.includes("BSC") || texto.includes("BOSTON SCIENTIFIC")) {
        if (texto.includes("PAMI")) return "Pami - BSC";
        if (texto.includes("OSECAC")) return "Osecac - BSC";
        return "Otra - BSC";
    }
   // Lógica Proper Case (primeras dos palabras)
    let partes = texto.split(" ").filter(p => p.length > 0);
    if (partes.length >= 2) {
        return toProperCase(partes[0]) + " " + toProperCase(partes[1]);
    } else if (partes.length === 1) {
        return toProperCase(partes[0]);
    }
    return texto;
}

function toProperCase(txt) {
    return txt.charAt(0).toUpperCase() + txt.slice(1).toLowerCase();
}

function exportarCSV(data, nombre="debug_preprocesado.csv"){

  if(!data || !data.length){
    console.warn("No hay datos para exportar");
    return;
  }

  const csv = Papa.unparse(data, {
    delimiter: ";"
  });

  // UTF-8 con BOM (clave para Excel)
  const BOM = "\uFEFF";
  const blob = new Blob([BOM + csv], { type: "text/csv;charset=utf-8;" });

  const url = URL.createObjectURL(blob);

  const a = document.createElement("a");
  a.href = url;
  a.download = nombre;
  a.click();

  URL.revokeObjectURL(url);
}

document.addEventListener("keydown", e => {
   if (["INPUT", "TEXTAREA", "SELECT"].includes(e.target.tagName)) return;

    if (e.key === "ArrowDown") {
        e.preventDefault(); // Evita que la ventana se mueva
        indiceSeleccionado++;
        actualizarSeleccion();
    } else if (e.key === "ArrowUp") {
        e.preventDefault(); // Evita que la ventana se mueva
        indiceSeleccionado--;
        actualizarSeleccion();
    } else if (e.key === " " || e.code === "Space") {
        e.preventDefault();
        toggleCheckOrdenSeleccionada();
    }
});

/* =========================
   CIERRE DE DROPDOWNS GLOBAL
========================= */
document.addEventListener("click", e => {
    const lista = document.getElementById("listaInstituciones");
    const input = document.getElementById("filtroInstitucion");

    // Si el clic no fue dentro del input ni dentro de la lista, la vaciamos
    if (e.target !== input && e.target !== lista) {
        lista.innerHTML = "";
    }
});
function borrarFiltros() {
    // 1. Limpiar inputs de texto
    document.getElementById("buscadorGlobal").value = "";
    document.getElementById("filtroInstitucion").value = "";
    document.getElementById("filtroVencimientoDesde").value = "";
    document.getElementById("filtroVencimientoHasta").value = "";
    
    // 2. Limpiar todos los select al valor por defecto ("")
    const selects = document.querySelectorAll('.filters select, .filtros-rapidos select');
    selects.forEach(sel => sel.value = "");

    // 3. Resetear variables de ordenamiento si lo deseas
    sortField = null;
    
    // 4. Aplicar los filtros (que ahora están vacíos)
    aplicarFiltros();
}

function limpiarDetalleOrden() {
    const vacio = document.getElementById("detalleVacio");
    const contenido = document.getElementById("detalleContenido");
    if(vacio) vacio.classList.remove("hidden");
    if(contenido) contenido.classList.add("hidden");

    const split = document.getElementById("split");
    if(split) split.classList.remove("detalle-abierto");
}

function actualizarLabelsInformativos() {
    const cantidadOrdenes = filtradas.length;
    const cantidadProductos = filtradas.reduce((acc, o) => acc + (o.detalles?.length || 0), 0);
    const cantidadFavoritas = filtradas.filter(o => esOrdenFavorita(o)).length;
    const cantidadCompletas = filtradas.filter(o => o.EstadoRecupero === "completo").length;
    const cantidadSeleccionadas = seleccionados.size;
    document.getElementById("labelCantidadOrdenes").textContent = cantidadOrdenes;
    document.getElementById("labelCantidadProductos").textContent = cantidadProductos;
    document.getElementById("labelCantidadFavoritas").textContent = cantidadFavoritas;
    document.getElementById("labelCantidadPedidas").textContent = `${cantidadCompletas}/${cantidadOrdenes}`;
    document.getElementById("labelCantidadSeleccionadas").textContent = cantidadSeleccionadas;
    document.getElementById("labelCantidadSeleccionadasSub").textContent = cantidadSeleccionadas;
    document.getElementById("labelCantidadOrdenesSub").textContent = cantidadOrdenes;

    // Barra desktop
    document.getElementById("labelCantidadOrdenesTituloDesktop").textContent = cantidadOrdenes;
    document.getElementById("kpiOrdenesDesktop").textContent = cantidadOrdenes;
    document.getElementById("kpiProductosDesktop").textContent = cantidadProductos;
    document.getElementById("kpiPedidosDesktop").textContent = `${cantidadCompletas}/${cantidadOrdenes}`;
    document.getElementById("kpiSeleccionadasDesktop").textContent = cantidadSeleccionadas;
}

function toggleSeleccionarTodos(event) {
    const isChecked = event.target.checked;
    const checkboxes = document.querySelectorAll(".check-orden");

    seleccionados.clear();
    checkboxes.forEach(cb => {
        cb.checked = isChecked;
        const ordenId = cb.getAttribute("data-id");
        if (isChecked) seleccionados.add(ordenId);
    });

    // Los checkboxes maestros (mobile, desktop y Modo Seba) tienen que quedar iguales
    const selAll = document.getElementById("selectAll");
    const selAllDesktop = document.getElementById("selectAllDesktop");
    const selAllModoSeba = document.getElementById("selectAllModoSeba");
    if (selAll) selAll.checked = isChecked;
    if (selAllDesktop) selAllDesktop.checked = isChecked;
    if (selAllModoSeba) selAllModoSeba.checked = isChecked;

   actualizarLabelsInformativos();
}

let ultimoCheckboxClicado = null;

function handleCheck(event, ordenId) {
    event.stopPropagation(); // Evita que se dispare el click de la fila (selección para detalle)

    // Selección de rango con Shift: marca todo entre el checkbox anterior
    // y este (dentro del mismo listado: tarjetas, tabla desktop o Modo Seba).
    if (event.shiftKey && ultimoCheckboxClicado && ultimoCheckboxClicado !== event.target) {
        const contenedor = event.target.closest("#ordenesList, #ordenesTablaDesktop, #tbodyModoSeba");
        const contenedorAnterior = ultimoCheckboxClicado.closest("#ordenesList, #ordenesTablaDesktop, #tbodyModoSeba");
        if (contenedor && contenedor === contenedorAnterior) {
            const checkboxes = Array.from(contenedor.querySelectorAll(".check-orden"));
            const idxActual = checkboxes.indexOf(event.target);
            const idxAnterior = checkboxes.indexOf(ultimoCheckboxClicado);
            if (idxActual !== -1 && idxAnterior !== -1) {
                const [desde, hasta] = idxActual > idxAnterior ? [idxAnterior, idxActual] : [idxActual, idxAnterior];
                for (let i = desde; i <= hasta; i++) {
                    checkboxes[i].checked = true;
                    seleccionados.add(checkboxes[i].dataset.id);
                }
                ultimoCheckboxClicado = event.target;
                actualizarLabelsInformativos();
                return;
            }
        }
    }

    if (event.target.checked) {
        seleccionados.add(ordenId);
    } else {
        seleccionados.delete(ordenId);
        const selAll = document.getElementById("selectAll");
        const selAllDesktop = document.getElementById("selectAllDesktop");
        const selAllModoSeba = document.getElementById("selectAllModoSeba");
        if (selAll) selAll.checked = false;
        if (selAllDesktop) selAllDesktop.checked = false;
        if (selAllModoSeba) selAllModoSeba.checked = false;
    }
    ultimoCheckboxClicado = event.target;
   actualizarLabelsInformativos();
}

function toggleCheckOrdenSeleccionada() {
    if (indiceSeleccionado < 0 || indiceSeleccionado >= filtradas.length) return;

    const ordenId = filtradas[indiceSeleccionado].Orden;
    const checkbox = document.querySelector(`.check-orden[data-id="${ordenId}"]`);
    if (!checkbox) return;

    checkbox.checked = !checkbox.checked;

    if (checkbox.checked) {
        seleccionados.add(ordenId);
    } else {
        seleccionados.delete(ordenId);
        document.getElementById("selectAll").checked = false;
    }
   actualizarLabelsInformativos();
}

/* =========================
   RECUPERO - CHEQUEO DE RESPALDO AL INICIAR
========================= */
intentarRestaurarBackup();

/* =========================================================
   MÓDULO DE ESTADÍSTICAS
   20 gráficos interactivos (Chart.js) sobre las órdenes cargadas.
   Se calculan sobre TODAS las órdenes cargadas (no sobre lo filtrado
   en la lista), para dar el panorama completo del archivo.
   Click en cualquier dato -> vuelve a la vista Órdenes ya filtrada.
========================================================= */

let instanciasGraficos = []; // para destruir y volver a crear al recargar un archivo

function ocultarTodasLasVistas(){
  document.getElementById("vistaOrdenes").classList.add("hidden");
  document.getElementById("vistaEstadisticas").classList.add("hidden");
  document.getElementById("vistaModoSeba").classList.add("hidden");
}

/** El botón "Volver a Órdenes" de la barra compartida solo tiene sentido
 * mostrarlo cuando NO estamos ya en la vista de Órdenes. */
function actualizarBotonVolver(estamosEnOrdenes){
  document.getElementById("btnVolverOrdenesMobile").classList.toggle("hidden", estamosEnOrdenes);
  document.getElementById("btnVolverOrdenesDesktop").classList.toggle("hidden", estamosEnOrdenes);
}

function mostrarVistaEstadisticas(){
  ocultarTodasLasVistas();
  document.getElementById("vistaEstadisticas").classList.remove("hidden");
  document.getElementById("statsCantidadOrdenes").textContent = ordenes.length;
  actualizarBotonVolver(false);
  renderEstadisticas();
}

function mostrarVistaOrdenes(){
  ocultarTodasLasVistas();
  document.getElementById("vistaOrdenes").classList.remove("hidden");
  actualizarBotonVolver(true);
}

function mostrarVistaModoSeba(){
  ocultarTodasLasVistas();
  document.getElementById("vistaModoSeba").classList.remove("hidden");
  actualizarBotonVolver(false);
  renderModoSeba();
}

document.getElementById("btnEstadisticas").onclick = mostrarVistaEstadisticas;
document.getElementById("btnModoSeba").onclick = mostrarVistaModoSeba;
document.getElementById("btnVolverOrdenesMobile").onclick = mostrarVistaOrdenes;
document.getElementById("btnVolverOrdenesDesktop").onclick = mostrarVistaOrdenes;

function quitarFiltroGrafico(){
  filtroExtra = null;
  document.getElementById("filtroVencimientoDesde").value = "";
  document.getElementById("filtroVencimientoHasta").value = "";
  document.getElementById("bannerFiltroGrafico").classList.add("hidden");
  aplicarFiltros();
}
document.getElementById("btnQuitarFiltroGrafico").onclick = quitarFiltroGrafico;

function irAOrdenesConFiltroFecha(etiqueta, desde, hasta){
  const fmt = (d) => d ? d.toISOString().slice(0,10) : "";
  document.getElementById("filtroVencimientoDesde").value = fmt(desde);
  document.getElementById("filtroVencimientoHasta").value = fmt(hasta);
  mostrarVistaOrdenes();
  document.getElementById("bannerFiltroGraficoTexto").textContent = `Filtro desde gráfico: ${etiqueta}`;
  document.getElementById("bannerFiltroGrafico").classList.remove("hidden");
  aplicarFiltros();
}

/* --- Helpers de agregación --- */

function calcularTodosLosProductos(){
  return ordenes.flatMap(o => (o.detalles || []));
}

function agregarCantidadPorCampo(campoFn){
  const map = {};
  ordenes.forEach(o => {
    const clave = campoFn(o) || "Sin dato";
    map[clave] = (map[clave] || 0) + 1;
  });
  return map;
}

function agregarTotalPorCampo(campoFn){
  const map = {};
  ordenes.forEach(o => {
    const clave = campoFn(o) || "Sin dato";
    map[clave] = (map[clave] || 0) + calcularTotalOrden(o);
  });
  return map;
}

function topNDeObjeto(map, n){
  const entradas = Object.entries(map).sort((a,b) => b[1]-a[1]);
  if(entradas.length <= n) return entradas;
  const top = entradas.slice(0, n);
  const restoSuma = entradas.slice(n).reduce((acc,[,v]) => acc+v, 0);
  if(restoSuma > 0) top.push(["Otras", restoSuma]);
  return top;
}

const MESES_CORTOS = ["Ene","Feb","Mar","Abr","May","Jun","Jul","Ago","Sep","Oct","Nov","Dic"];

function obtenerMesAnoLabel(fechaStr){
  const f = parsearFechaDDMMYYYY(fechaStr);
  if(!f) return null;
  return `${MESES_CORTOS[f.getMonth()]} ${f.getFullYear()}`;
}

function obtenerMesAnoOrden(fechaStr){
  const f = parsearFechaDDMMYYYY(fechaStr);
  if(!f) return null;
  return f.getFullYear()*100 + (f.getMonth()+1);
}

/** Junta cantidad y (opcional) suma de Total por mes, ordenado cronológicamente. */
function agregarPorMes(obtenerFechaFn, obtenerTotalFn){
  const cant = {}, total = {}, orden = {};
  ordenes.forEach(o => {
    const fechaStr = obtenerFechaFn(o);
    const label = obtenerMesAnoLabel(fechaStr);
    if(!label) return;
    cant[label] = (cant[label] || 0) + 1;
    if(obtenerTotalFn) total[label] = (total[label] || 0) + obtenerTotalFn(o);
    orden[label] = obtenerMesAnoOrden(fechaStr);
  });
  const labels = Object.keys(cant).sort((a,b) => orden[a]-orden[b]);
  return { labels, cant: labels.map(l => cant[l]), total: labels.map(l => total[l] || 0) };
}

function formatMoneyCorto(valor){
  const signo = valor < 0 ? "-" : "";
  const abs = Math.abs(valor);
  if(abs >= 1000000) return signo + "$" + (abs/1000000).toFixed(1).replace(/\.0$/,"") + "M";
  if(abs >= 1000) return signo + "$" + (abs/1000).toFixed(0) + "K";
  return signo + "$" + abs.toFixed(0);
}

const PALETA = ["#0d9488","#2563eb","#f97316","#dc2626","#7c3aed","#16a34a","#d97706","#0ea5e9","#db2777","#65a30d","#94a3b8","#0f766e"];

/** Rangos de fecha (Date) para cada bucket de "días hasta vencer". */
function bucketsVencimientoRangos(){
  const hoy = new Date(); hoy.setHours(0,0,0,0);
  const addDias = (d,n) => { const r = new Date(d); r.setDate(r.getDate()+n); return r; };
  return {
    "Vencidos": { desde: null, hasta: addDias(hoy,-1) },
    "0-30 días": { desde: hoy, hasta: addDias(hoy,30) },
    "31-60 días": { desde: addDias(hoy,31), hasta: addDias(hoy,60) },
    "61-90 días": { desde: addDias(hoy,61), hasta: addDias(hoy,90) },
    "+90 días": { desde: addDias(hoy,91), hasta: null }
  };
}

function calcularBucketsVencimiento(){
  const rangos = bucketsVencimientoRangos();
  const hoy = new Date(); hoy.setHours(0,0,0,0);
  const buckets = { "Vencidos":0, "0-30 días":0, "31-60 días":0, "61-90 días":0, "+90 días":0 };
  calcularTodosLosProductos().forEach(d => {
    const f = parsearFechaDDMMYYYY(d.Vencimiento);
    if(!f) return;
    const dias = Math.floor((f - hoy) / 86400000);
    if(dias < 0) buckets["Vencidos"]++;
    else if(dias <= 30) buckets["0-30 días"]++;
    else if(dias <= 60) buckets["31-60 días"]++;
    else if(dias <= 90) buckets["61-90 días"]++;
    else buckets["+90 días"]++;
  });
  return { labels: Object.keys(buckets), data: Object.values(buckets), rangos };
}

const BINS_TOTAL = [
  { label: "Sin Total", min: -Infinity, max: 0.001 },
  { label: "$1 - $100K", min: 0.001, max: 100000 },
  { label: "$100K - $500K", min: 100000, max: 500000 },
  { label: "$500K - $1M", min: 500000, max: 1000000 },
  { label: "$1M - $3M", min: 1000000, max: 3000000 },
  { label: "+$3M", min: 3000000, max: Infinity }
];

function calcularHistogramaTotal(){
  const data = BINS_TOTAL.map(() => 0);
  ordenes.forEach(o => {
    const t = calcularTotalOrden(o);
    const idx = BINS_TOTAL.findIndex(b => t >= b.min && t < b.max);
    if(idx >= 0) data[idx]++;
  });
  return { labels: BINS_TOTAL.map(b => b.label), data };
}

/* --- Construcción genérica de cada tarjeta + gráfico --- */

function crearTarjetaGrafico(id, titulo, hint, anchoInterno){
  const div = document.createElement("div");
  div.className = anchoInterno ? "chart-card chart-card-ancho" : "chart-card";
  const wrapInterno = anchoInterno
    ? `<div class="chart-card-scroll-x"><div style="width:${anchoInterno}px; height:100%;"><canvas id="${id}"></canvas></div></div>`
    : `<canvas id="${id}"></canvas>`;
  div.innerHTML = `
    <div class="chart-card-titulo">${titulo}</div>
    <div class="chart-card-canvas-wrap">${wrapInterno}</div>
    ${hint ? `<div class="chart-card-hint">${hint}</div>` : ""}
  `;
  document.getElementById("graficosGrid").appendChild(div);
  return div.querySelector("canvas");
}

function construirGrafico(id, titulo, tipo, labels, datasets, onClickLabel, hint, anchoPorMes){
  // Los gráficos de línea temporal (mes a mes) reciben ancho fijo por mes
  // + scroll horizontal, para que cada mes se vea separado y legible en
  // vez de amontonarse todos en el ancho fijo de la tarjeta.
  const anchoInterno = anchoPorMes ? Math.max(labels.length * anchoPorMes, 320) : null;
  const canvas = crearTarjetaGrafico(id, titulo, hint || "Click en un dato para ver esas órdenes", anchoInterno);
  const chart = new Chart(canvas, {
    type: tipo,
    data: { labels, datasets },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      indexAxis: (tipo === "bar" && datasets[0]._horizontal) ? "y" : "x",
      plugins: {
        legend: { display: tipo === "doughnut" || datasets.length > 1, position: "bottom", labels: { boxWidth: 11, font: { size: 10.5 } } },
        tooltip: {
          callbacks: datasets[0]._esMoneda ? {
            label: (ctx) => `${ctx.dataset.label || ""}: ${formatMoneyCorto(ctx.parsed.y ?? ctx.parsed.x ?? ctx.parsed)}`
          } : undefined
        }
      },
      scales: (tipo === "doughnut") ? undefined : {
        x: { ticks: { font: { size: 10 } } },
        y: { ticks: { font: { size: 10 }, callback: datasets[0]._esMoneda && datasets[0]._horizontal ? (v) => formatMoneyCorto(v) : undefined } }
      },
      onClick: (evt, elements, chart) => {
        if(!elements.length || !onClickLabel) return;
        const idx = elements[0].index;
        onClickLabel(chart.data.labels[idx]);
      }
    }
  });
  instanciasGraficos.push(chart);
}

function renderEstadisticas(){
  // Destruir gráficos anteriores (si se recarga un archivo o se vuelve a entrar)
  instanciasGraficos.forEach(c => c.destroy());
  instanciasGraficos = [];
  document.getElementById("graficosGrid").innerHTML = "";
  document.getElementById("statsCantidadOrdenes").textContent = ordenes.length;

  const filtroInst = (v) => aplicarFiltroDesdeGrafico("Institucion", v, `Institución: ${v}`);
  const filtroOS = (v) => aplicarFiltroDesdeGrafico("ObraSocial", v, `Obra Social: ${v}`);
  const filtroSec = (v) => aplicarFiltroDesdeGrafico("Secretaria", v, `Secretaría: ${v}`);
  const filtroPrio = (v) => aplicarFiltroDesdeGrafico("Prioridad", v, `Prioridad: ${v}`);
  const filtroEstado = (v) => aplicarFiltroDesdeGrafico("EstadoRecupero", v, `Estado de Recupero: ${v}`);

  /* ===== INSTITUCIÓN (3) ===== */
  const instCant = topNDeObjeto(agregarCantidadPorCampo(o => o.Institucion), 10);
  construirGrafico("g-inst-cant", "Cantidad de órdenes por Institución", "bar",
    instCant.map(e=>e[0]), [{ label: "Órdenes", data: instCant.map(e=>e[1]), backgroundColor: PALETA[0], _horizontal: true }],
    filtroInst);

  const instPct = topNDeObjeto(agregarCantidadPorCampo(o => o.Institucion), 7);
  construirGrafico("g-inst-pct", "% de órdenes por Institución", "doughnut",
    instPct.map(e=>e[0]), [{ data: instPct.map(e=>e[1]), backgroundColor: PALETA }],
    filtroInst);

  const instTotal = topNDeObjeto(agregarTotalPorCampo(o => o.Institucion), 10);
  construirGrafico("g-inst-total", "Total $ por Institución", "bar",
    instTotal.map(e=>e[0]), [{ label: "Total", data: instTotal.map(e=>e[1]), backgroundColor: PALETA[1], _horizontal: true, _esMoneda: true }],
    filtroInst);

  /* ===== OBRA SOCIAL (3) ===== */
  const osCant = topNDeObjeto(agregarCantidadPorCampo(o => o.ObraSocial), 10);
  construirGrafico("g-os-cant", "Cantidad de órdenes por Obra Social", "bar",
    osCant.map(e=>e[0]), [{ label: "Órdenes", data: osCant.map(e=>e[1]), backgroundColor: PALETA[2], _horizontal: true }],
    filtroOS);

  const osPct = topNDeObjeto(agregarCantidadPorCampo(o => o.ObraSocial), 7);
  construirGrafico("g-os-pct", "% de órdenes por Obra Social", "doughnut",
    osPct.map(e=>e[0]), [{ data: osPct.map(e=>e[1]), backgroundColor: PALETA }],
    filtroOS);

  const osTotal = topNDeObjeto(agregarTotalPorCampo(o => o.ObraSocial), 10);
  construirGrafico("g-os-total", "Total $ por Obra Social", "bar",
    osTotal.map(e=>e[0]), [{ label: "Total", data: osTotal.map(e=>e[1]), backgroundColor: PALETA[3], _horizontal: true, _esMoneda: true }],
    filtroOS);

  /* ===== FECHA CX (2) ===== */
  const porMesCX = agregarPorMes(o => o.FechaCX, o => calcularTotalOrden(o));
  construirGrafico("g-fechacx-cant", "Cantidad de órdenes por mes (Fecha Cx)", "line",
    porMesCX.labels, [{ label: "Órdenes", data: porMesCX.cant, borderColor: PALETA[0], backgroundColor: PALETA[0], tension: 0.25 }],
    (label) => aplicarFiltroDesdeGrafico("MesFechaCX", label, `Fecha Cx: ${label}`),
    null, 70);

  construirGrafico("g-fechacx-total", "Total $ por mes (Fecha Cx)", "line",
    porMesCX.labels, [{ label: "Total $", data: porMesCX.total, borderColor: PALETA[1], backgroundColor: PALETA[1], tension: 0.25, _esMoneda: true }],
    (label) => aplicarFiltroDesdeGrafico("MesFechaCX", label, `Fecha Cx: ${label}`),
    null, 70);

  /* ===== FECHA DE VENCIMIENTO (3) ===== */
  const porMesVenc = (() => {
    const cant = {}, orden = {};
    calcularTodosLosProductos().forEach(d => {
      const label = obtenerMesAnoLabel(d.Vencimiento);
      if(!label) return;
      cant[label] = (cant[label] || 0) + 1;
      orden[label] = obtenerMesAnoOrden(d.Vencimiento);
    });
    const labels = Object.keys(cant).sort((a,b) => orden[a]-orden[b]);
    return { labels, data: labels.map(l => cant[l]) };
  })();
  construirGrafico("g-venc-mes", "Cantidad de productos por mes de vencimiento", "bar",
    porMesVenc.labels, [{ label: "Productos", data: porMesVenc.data, backgroundColor: PALETA[4] }],
    (label) => {
      // Primer y último día del mes clickeado
      const [mesTxt, anoTxt] = label.split(" ");
      const mesIdx = MESES_CORTOS.indexOf(mesTxt);
      const desde = new Date(Number(anoTxt), mesIdx, 1);
      const hasta = new Date(Number(anoTxt), mesIdx + 1, 0);
      irAOrdenesConFiltroFecha(`Vencimiento ${label}`, desde, hasta);
    },
    "Filtra órdenes con productos que vencen ese mes", 70);

  const buckets = calcularBucketsVencimiento();
  construirGrafico("g-venc-buckets", "Productos por vencer (desde hoy)", "bar",
    buckets.labels, [{ label: "Productos", data: buckets.data, backgroundColor: ["#dc2626","#f97316","#d97706","#eab308","#16a34a"] }],
    (label) => {
      const r = buckets.rangos[label];
      irAOrdenesConFiltroFecha(`Vencimiento ${label}`, r.desde, r.hasta);
    },
    "Filtra órdenes con productos en ese rango de vencimiento");

  construirGrafico("g-venc-linea", "Evolución de vencimientos por mes", "line",
    porMesVenc.labels, [{ label: "Productos que vencen", data: porMesVenc.data, borderColor: PALETA[5], backgroundColor: PALETA[5], tension: 0.25, fill: true }],
    (label) => {
      const [mesTxt, anoTxt] = label.split(" ");
      const mesIdx = MESES_CORTOS.indexOf(mesTxt);
      const desde = new Date(Number(anoTxt), mesIdx, 1);
      const hasta = new Date(Number(anoTxt), mesIdx + 1, 0);
      irAOrdenesConFiltroFecha(`Vencimiento ${label}`, desde, hasta);
    },
    null, 70);

  /* ===== PRIORIDAD (2) ===== */
  const prioCant = Object.entries(agregarCantidadPorCampo(o => o.Prioridad));
  construirGrafico("g-prio-pct", "% de órdenes por Prioridad", "doughnut",
    prioCant.map(e=>e[0]), [{ data: prioCant.map(e=>e[1]), backgroundColor: PALETA }],
    filtroPrio);

  const prioridades = [...new Set(ordenes.map(o => o.Prioridad || "Sin dato"))];
  const estadosParaStack = ESTADOS_RECUPERO.map((e,i) => ({
    label: e.label,
    data: prioridades.map(p => ordenes.filter(o => (o.Prioridad || "Sin dato") === p && o.EstadoRecupero === e.key).length),
    backgroundColor: [ "#94a3b8", "#f97316", "#16a34a" ][i] || PALETA[i]
  }));
  construirGrafico("g-prio-estado", "Estado de Recupero por Prioridad", "bar",
    prioridades, estadosParaStack.map(ds => ({...ds, stack: "s"})),
    filtroPrio);

  /* ===== SECRETARÍA (3) ===== */
  const secCant = topNDeObjeto(agregarCantidadPorCampo(o => o.Secretaria || "Sin Asignar"), 10);
  construirGrafico("g-sec-cant", "Cantidad de órdenes por Secretaría", "bar",
    secCant.map(e=>e[0]), [{ label: "Órdenes", data: secCant.map(e=>e[1]), backgroundColor: PALETA[6], _horizontal: true }],
    filtroSec);

  const secPct = topNDeObjeto(agregarCantidadPorCampo(o => o.Secretaria || "Sin Asignar"), 7);
  construirGrafico("g-sec-pct", "% de órdenes por Secretaría", "doughnut",
    secPct.map(e=>e[0]), [{ data: secPct.map(e=>e[1]), backgroundColor: PALETA }],
    filtroSec);

  const secTotal = topNDeObjeto(agregarTotalPorCampo(o => o.Secretaria || "Sin Asignar"), 10);
  construirGrafico("g-sec-total", "Total $ por Secretaría", "bar",
    secTotal.map(e=>e[0]), [{ label: "Total", data: secTotal.map(e=>e[1]), backgroundColor: PALETA[7], _horizontal: true, _esMoneda: true }],
    filtroSec);

  /* ===== TOTAL / PRECIO (3) ===== */
  const top10Ordenes = [...ordenes].sort((a,b) => calcularTotalOrden(b) - calcularTotalOrden(a)).slice(0,10);
  construirGrafico("g-total-top10", "Top 10 órdenes por Total", "bar",
    top10Ordenes.map(o => o.Orden), [{ label: "Total", data: top10Ordenes.map(o => calcularTotalOrden(o)), backgroundColor: PALETA[8], _horizontal: true, _esMoneda: true }],
    (label) => aplicarFiltroDesdeGrafico("OrdenExacta", label, `Orden: ${label}`),
    "Click para ver esa orden puntual");

  const hist = calcularHistogramaTotal();
  construirGrafico("g-total-hist", "Distribución de órdenes por monto", "bar",
    hist.labels, [{ label: "Órdenes", data: hist.data, backgroundColor: PALETA[9] }],
    (label) => {
      const bin = BINS_TOTAL.find(b => b.label === label);
      aplicarFiltroDesdeGrafico("RangoTotal", { min: bin.min, max: bin.max }, `Monto: ${label}`);
    });

  const totalPorEstado = ESTADOS_RECUPERO.map(e => ({
    label: e.label,
    valor: ordenes.filter(o => o.EstadoRecupero === e.key).reduce((acc,o) => acc + calcularTotalOrden(o), 0)
  }));
  construirGrafico("g-total-estado", "Total $ acumulado por Estado de Recupero", "doughnut",
    totalPorEstado.map(e=>e.label), [{ data: totalPorEstado.map(e=>e.valor), backgroundColor: ["#94a3b8","#f97316","#16a34a"], _esMoneda: true }],
    filtroEstado);

  /* ===== ESTADO GENERAL (1) ===== */
  const estadoCant = ESTADOS_RECUPERO.map(e => ({ label: e.label, valor: ordenes.filter(o => o.EstadoRecupero === e.key).length }));
  construirGrafico("g-estado-cant", "Cantidad de órdenes por Estado de Recupero", "doughnut",
    estadoCant.map(e=>e.label), [{ data: estadoCant.map(e=>e.valor), backgroundColor: ["#94a3b8","#f97316","#16a34a"] }],
    filtroEstado);
}

/* =========================================================
   MODO SEBA — lista plana de productos (una fila por producto,
   no por orden), con las mismas columnas que ya usamos en otros
   lados. Respeta los filtros activos y toda la interactividad
   (click para pintar, checkbox para seleccionar) del resto del sistema.
========================================================= */

let sortFieldModoSeba = null;
let ordenAscModoSeba = true;

/** Campos que viven en la ORDEN (el resto se toma del detalle de producto). */
const CAMPOS_ORDEN_MODO_SEBA = new Set(["Orden","Apellido","Nombre","Dni","ObraSocial","FechaCX","Institucion","Medico","CI","Foja","Devolucion"]);
const CAMPOS_FECHA_MODO_SEBA = new Set(["FechaR","Vencimiento","FechaCX"]);
const CAMPOS_NUMERICOS_MODO_SEBA = new Set(["Q"]);

function obtenerValorOrdenModoSeba(fila, campo){
  const origen = CAMPOS_ORDEN_MODO_SEBA.has(campo) ? fila.o : fila.d;
  const valor = origen[campo];

  if(CAMPOS_FECHA_MODO_SEBA.has(campo)){
    const f = parsearFechaDDMMYYYY(valor);
    return f ? f.getTime() : -Infinity;
  }
  if(CAMPOS_NUMERICOS_MODO_SEBA.has(campo)){
    const n = parseFloat(valor);
    return isNaN(n) ? -Infinity : n;
  }
  return (valor || "").toString().toLowerCase();
}

function sortByModoSeba(campo){
  if(sortFieldModoSeba === campo){ ordenAscModoSeba = !ordenAscModoSeba; }
  else { sortFieldModoSeba = campo; ordenAscModoSeba = true; }

  document.querySelectorAll("#filaEncabezadoModoSeba th").forEach(th => th.classList.remove("active","asc","desc"));
  document.querySelectorAll("#filaEncabezadoModoSeba th").forEach(th => {
    const onclick = th.getAttribute("onclick") || "";
    if(onclick.includes(`'${campo}'`)){
      th.classList.add("active");
      th.classList.add(ordenAscModoSeba ? "asc" : "desc");
    }
  });

  renderModoSeba();
}

function renderModoSeba(){
  const tbody = document.getElementById("tbodyModoSeba");
  tbody.innerHTML = "";

  // 1. Armar el arreglo plano (una entrada por producto)
  let filas = [];
  filtradas.forEach(o => {
    const claves = construirClavesProductosOrden(o.Orden, o.detalles);
    (o.detalles || []).forEach((d, i) => {
      filas.push({ o, d, clave: claves[i] });
    });
  });

  // 2. Ordenar, si hay una columna activa
  if(sortFieldModoSeba){
    const campo = sortFieldModoSeba;
    const asc = ordenAscModoSeba;
    filas.sort((a, b) => {
      const va = obtenerValorOrdenModoSeba(a, campo);
      const vb = obtenerValorOrdenModoSeba(b, campo);
      if(va < vb) return asc ? -1 : 1;
      if(va > vb) return asc ? 1 : -1;
      return 0;
    });
  }

  // 3. Construir las filas ya ordenadas
  const historialProducto = cargarHistorialProducto();

  filas.forEach(({ o, d, clave }) => {
      const estadoActual = historialProducto[clave] || "";
      const estaChequeado = seleccionados.has(o.Orden) ? "checked" : "";

      const tr = document.createElement("tr");
      tr.className = claseFilaProducto(estadoActual);
      tr.dataset.claveProductoTabla = clave;

      tr.innerHTML = `
        <td class="celda-check"><input type="checkbox" class="check-orden" data-id="${o.Orden}" ${estaChequeado} onclick="handleCheck(event, '${o.Orden}')"></td>
        <td>${o.Orden}</td>
        <td>${formatearRemitoCorto(d.Remito)}</td>
        <td>${d.FechaR || "-"}</td>
        <td>${o.Apellido || ""}</td>
        <td>${o.Nombre || ""}</td>
        <td>${o.Dni || "-"}</td>
        <td>${o.ObraSocial || ""}</td>
        <td>${quitarCorchetes(d.Producto)}</td>
        <td>${d.Q || "-"}</td>
        <td>${d.Lote || "-"}</td>
        <td>${d.Serie || "-"}</td>
        <td>${d.Vencimiento || "-"}</td>
        <td>${o.FechaCX || ""}</td>
        <td>${o.Institucion || ""}</td>
        <td>${o.Medico || ""}</td>
        <td class="celda-dot"><span class="semaforo-dot ${o.CI === 'VERDADERO' ? 'si' : 'no'}"></span></td>
        <td class="celda-dot"><span class="semaforo-dot ${o.Foja === 'VERDADERO' ? 'si' : 'no'}"></span></td>
        <td class="celda-dot"><span class="semaforo-dot ${o.Devolucion === 'VERDADERO' ? 'dev-pendiente' : 'dev-ok'}"></span></td>
      `;

      tr.onclick = (e) => {
        if(e.target.type === "checkbox") return;
        cicloEstadoProducto(e, clave);
      };

      tbody.appendChild(tr);
  });

  document.getElementById("modoSebaCantidad").textContent = filas.length;
  inicializarResizeColumnas();
}

/** Habilita el drag-to-resize en cada columna de la tabla de Modo Seba (una sola vez; no rompe nada si se llama de nuevo). */
let resizeYaInicializado = false;
function inicializarResizeColumnas(){
  if(resizeYaInicializado) return;
  resizeYaInicializado = true;

  const tabla = document.getElementById("tablaModoSeba");
  const cols = tabla.querySelectorAll("colgroup col");
  const encabezados = document.querySelectorAll("#filaEncabezadoModoSeba th");

  const obtenerX = (e) => (e.touches && e.touches.length) ? e.touches[0].clientX : e.clientX;

  encabezados.forEach((th, idx) => {
    if(idx === encabezados.length - 1) return; // a la última columna no le hace falta manija
    const handle = document.createElement("div");
    handle.className = "resize-handle";
    th.appendChild(handle);

    const iniciarResize = (e) => {
      e.preventDefault();
      e.stopPropagation();
      const col = cols[idx];
      const anchoInicial = col.getBoundingClientRect().width;
      const xInicial = obtenerX(e);
      handle.classList.add("resizing");

      const mover = (eMove) => {
        const nuevoAncho = Math.max(36, anchoInicial + (obtenerX(eMove) - xInicial));
        col.style.width = `${nuevoAncho}px`;
        actualizarAnchoTotalTabla();
      };
      const soltar = () => {
        handle.classList.remove("resizing");
        document.removeEventListener("mousemove", mover);
        document.removeEventListener("mouseup", soltar);
        document.removeEventListener("touchmove", mover);
        document.removeEventListener("touchend", soltar);
      };
      document.addEventListener("mousemove", mover);
      document.addEventListener("mouseup", soltar);
      document.addEventListener("touchmove", mover, { passive: false });
      document.addEventListener("touchend", soltar);
    };

    handle.addEventListener("mousedown", iniciarResize);
    handle.addEventListener("touchstart", iniciarResize, { passive: false });
  });

  actualizarAnchoTotalTabla();
}

/** Suma el ancho de todas las columnas y se lo aplica a la tabla como ancho
 * propio. Con table-layout:fixed, si la tabla no tiene un ancho explícito
 * que reaccione a los cambios, el navegador nunca "reflowa" el ancho total
 * al agrandar una sola columna por JS — el cambio queda sin efecto visual,
 * aunque el <col> sí haya cambiado. Por eso lo recalculamos a mano en
 * cada resize. */
function actualizarAnchoTotalTabla(){
  const tabla = document.getElementById("tablaModoSeba");
  if(!tabla) return;
  const cols = tabla.querySelectorAll("colgroup col");
  let total = 0;
  cols.forEach(c => { total += parseFloat(c.style.width) || 0; });
  tabla.style.width = `${total}px`;
}
