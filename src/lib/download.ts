/**
 * Save a blob as a file through a temporary link. The link is in the document
 * while it is clicked, and the object URL is revoked a little later, so a browser
 * that starts the download asynchronously still finds the URL.
 */
export function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
