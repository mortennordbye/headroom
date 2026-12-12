/**
 * The eval uses only ports in the OS's ephemeral range. Real instances on this
 * machine listen below it: 8080 (the local copy), 3001 (dev) and 3737-3756 (the
 * desktop app).
 */
export const MIN_EVAL_PORT = 32768;
