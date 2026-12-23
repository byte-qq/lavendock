export const workspaceTransferBytes = 50 * 1024 * 1024;
export const workspaceTransferEntries = 2000;
export const workspaceTrashName = '.lezi-trash';
export const workspaceUploadPrefix = '.lezi-upload-';

export function isWorkspaceMetadata(name) {
  return ['.git', '.codex', '.ssh', workspaceTrashName].includes(name) || name.startsWith(workspaceUploadPrefix);
}
