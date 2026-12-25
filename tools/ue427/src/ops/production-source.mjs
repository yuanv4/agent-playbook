// Apply at every directory level, before reading, hashing or copying any bytes.
export function isProductionSourceEntry(name) {
  return !/^(?:tests|binaries|intermediate|saved)$|Tests\.cpp$|\.(?:dll|pdb|obj|log)$/i.test(name);
}
