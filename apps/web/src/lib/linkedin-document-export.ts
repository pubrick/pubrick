// Only pass the JPEGs rendered by our canvas to jsPDF, never user-supplied PDFs or HTML.
export async function buildLinkedinPdf(images: Blob[], title: string) {
  if (images.length < 2 || images.length > 10) throw new Error("Expected 2–10 pages.");
  const { jsPDF } = await import("jspdf");
  const pdf = new jsPDF({
    unit: "pt",
    format: [540, 675],
    orientation: "portrait",
    compress: true,
  });
  pdf.setProperties({ title });
  for (const [index, image] of images.entries()) {
    if (image.type !== "image/jpeg" || !image.size) throw new Error("Missing slide JPEG.");
    if (index) pdf.addPage([540, 675], "portrait");
    pdf.addImage(
      new Uint8Array(await image.arrayBuffer()),
      "JPEG",
      0,
      0,
      540,
      675,
      `slide-${index}`,
    );
  }
  return new Blob([pdf.output("arraybuffer")], { type: "application/pdf" });
}
