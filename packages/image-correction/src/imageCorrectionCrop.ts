const ANGLE_EPSILON = 1e-6;

function normalizeAngle(angleDegrees: number) {
  const normalized = Math.abs(Number(angleDegrees) || 0) % 180;
  return normalized > 90 ? 180 - normalized : normalized;
}

/**
 * 计算旋转后完全落在原图内的最大轴对齐矩形，避免扩大画布产生补色边。
 */
export function largestInnerRectangle(width: number, height: number, angleDegrees: number) {
  const sourceWidth = Math.max(1, Number(width) || 1);
  const sourceHeight = Math.max(1, Number(height) || 1);
  const angle = (normalizeAngle(angleDegrees) * Math.PI) / 180;
  if (angle < ANGLE_EPSILON) {
    return { width: Math.floor(sourceWidth), height: Math.floor(sourceHeight) };
  }
  if (Math.abs(angle - Math.PI / 2) < ANGLE_EPSILON) {
    return { width: Math.floor(sourceHeight), height: Math.floor(sourceWidth) };
  }

  const sine = Math.abs(Math.sin(angle));
  const cosine = Math.abs(Math.cos(angle));
  const widthIsLonger = sourceWidth >= sourceHeight;
  const longSide = widthIsLonger ? sourceWidth : sourceHeight;
  const shortSide = widthIsLonger ? sourceHeight : sourceWidth;
  let cropWidth: number;
  let cropHeight: number;

  if (shortSide <= 2 * sine * cosine * longSide || Math.abs(sine - cosine) < ANGLE_EPSILON) {
    const halfShortSide = shortSide / 2;
    const shortProjection = Math.max(sine, ANGLE_EPSILON);
    const longProjection = Math.max(cosine, ANGLE_EPSILON);
    if (widthIsLonger) {
      cropWidth = halfShortSide / shortProjection;
      cropHeight = halfShortSide / longProjection;
    } else {
      cropWidth = halfShortSide / longProjection;
      cropHeight = halfShortSide / shortProjection;
    }
  } else {
    const cosineDoubleAngle = cosine * cosine - sine * sine;
    cropWidth = (sourceWidth * cosine - sourceHeight * sine) / cosineDoubleAngle;
    cropHeight = (sourceHeight * cosine - sourceWidth * sine) / cosineDoubleAngle;
  }

  // 最大内切矩形仍会贴近源图边界；按短边增加安全内缩，去掉旋转插值和扫描件原始暗边。
  const safetyInset = Math.max(2, Math.min(8, Math.ceil(shortSide * 0.0015)));
  return {
    width: Math.max(1, Math.floor(cropWidth) - safetyInset * 2),
    height: Math.max(1, Math.floor(cropHeight) - safetyInset * 2),
  };
}
