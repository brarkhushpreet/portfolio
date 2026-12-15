/** A single texture for both the individual particles and the folding sheet. */
export function sampleProject(image: HTMLImageElement) {
  const buffer = document.createElement("canvas");
  buffer.width = Math.min(1264, image.naturalWidth);
  buffer.height = Math.round(buffer.width / 2);
  const context = buffer.getContext("2d");
  if (!context) return null;
  context.drawImage(image, 0, 0, buffer.width, buffer.height);
  return context.getImageData(0, 0, buffer.width, buffer.height);
}
