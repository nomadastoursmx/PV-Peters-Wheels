/*
 * Configuración pública de Supabase.
 * La publishable/anon key es pública por diseño: los permisos reales los aplica
 * PostgreSQL con Row Level Security. NUNCA coloques aquí la service_role key
 * ni la contraseña de la base de datos.
 */
window.PW_CONFIG = Object.assign({
  supabaseUrl: 'https://mbsoliceafvuhygsacfs.supabase.co',
  supabaseKey: 'sb_publishable_Qu8Qcn6qLma-QUvwtPjsyQ_ZyWiBe90',
  syncEnabled: true,
  syncIntervalMs: 30000,
}, window.PW_CONFIG || {});
