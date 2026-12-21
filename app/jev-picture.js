// A copy of a screen picture that fits what Jev accepts: a JPEG with each
// side from 280 to 1568 pixels. Returns null when no size fits, such as a
// very long strip. `nativeImage` is Electron's, passed in so this loads and
// is tested without it.
//
// A picture of the whole screen is only ever made smaller. With `closeUp`
// the picture is a part of the screen, and it is enlarged so that a small
// control is big enough for Jev to aim at. jev.js says how large.
const { fit, closeUpSide } = require("./jev");

function jevPicture(nativeImage, frame, closeUp) {
  if (typeof frame !== "string" || !frame.startsWith("data:image/"))
    return null;
  const image = nativeImage.createFromDataURL(frame);
  const { width, height } = image.getSize();
  const size = fit(width, height, closeUp === true ? closeUpSide : undefined);
  if (!size) return null;
  const same = size.width === width && size.height === height;
  const sized = same ? image : image.resize(size);
  const bytes = sized.toJPEG(80);
  return bytes.length
    ? { format: "jpg", base64: bytes.toString("base64") }
    : null;
}

module.exports = { jevPicture };
