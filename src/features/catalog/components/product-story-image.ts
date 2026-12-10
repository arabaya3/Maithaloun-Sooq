import { getImageProps } from "next/image";

function loadImage(src: string) {
  const image = new Image();
  image.src = src;
  return image.decode().then(() => image);
}

export async function createProductStory({
  name,
  detail,
  price,
  photo,
  direction,
  domain,
}: {
  name: string;
  detail: string;
  price: string;
  photo?: string;
  direction: CanvasDirection;
  domain: string;
}) {
  const photoSrc = photo
    ? getImageProps({ src: photo, alt: "", width: 828, height: 828 }).props.src
    : null;
  const [logo, image] = await Promise.all([
    loadImage("/brand/logo/maytha-mark-v5.png"),
    photoSrc ? loadImage(photoSrc) : null,
    document.fonts.load('600 66px "Readex Pro"', name + detail).catch(() => []),
  ]);
  const canvas = document.createElement("canvas");
  canvas.width = 1080;
  canvas.height = 1920;
  const context = canvas.getContext("2d");
  if (!context) throw new Error("Canvas unavailable");

  context.fillStyle = "#fcf5ea";
  context.fillRect(0, 0, 1080, 1920);
  context.fillStyle = "#fff";
  context.beginPath();
  context.roundRect(72, 340, 936, 1240, 46);
  context.fill();

  const logoHeight = (130 * logo.height) / logo.width;
  context.drawImage(logo, 475, 140, 130, logoHeight);
  context.fillStyle = "#0e5a2f";
  context.textAlign = "center";
  context.font = '600 36px "Readex Pro", sans-serif';
  context.fillText("MAYTHA MARKET", 540, 303);

  if (image) {
    const scale = Math.min(818 / image.width, 770 / image.height);
    const width = image.width * scale;
    const height = image.height * scale;
    context.drawImage(
      image,
      (1080 - width) / 2,
      385 + (770 - height) / 2,
      width,
      height,
    );
  }

  const nameY = image ? 1260 : 875;
  context.direction = direction;
  context.fillStyle = "#15241b";
  context.font = '600 64px "Readex Pro", sans-serif';
  const lines: string[] = [];
  let line = "";
  for (const word of name.split(/\s+/)) {
    const next = line ? `${line} ${word}` : word;
    if (line && context.measureText(next).width > 800) {
      lines.push(line);
      line = word;
    } else {
      line = next;
    }
  }
  lines.push(line);
  lines.slice(0, 3).forEach((text, index) => {
    context.fillText(
      index === 2 && lines.length > 3 ? `${text}…` : text,
      540,
      nameY + index * 72,
      800,
    );
  });

  if (detail) {
    context.fillStyle = "#55635a";
    context.font = '400 38px "Readex Pro", sans-serif';
    context.fillText(detail, 540, nameY + Math.min(lines.length, 3) * 72, 800);
  }

  context.fillStyle = "#0e5a2f";
  context.beginPath();
  context.roundRect(260, 1615, 560, 135, 68);
  context.fill();
  context.fillStyle = "#fff";
  context.direction = "ltr";
  context.font = '700 76px "Readex Pro", sans-serif';
  context.fillText(price, 540, 1709, 470);
  context.fillStyle = "#55635a";
  context.font = '400 37px "Readex Pro", sans-serif';
  context.fillText(domain, 540, 1812, 850);

  return new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob) resolve(blob);
      else reject(new Error("Story image unavailable"));
    }, "image/png");
  });
}
