import { v2 as cloudinary } from "cloudinary";
import { recordUpload } from "@/lib/serviceHealth";
import { ownCloudinaryUrl } from "@/lib/validation";

cloudinary.config({
  cloud_name: process.env.CLOUDINARY_CLOUD_NAME!,
  api_key: process.env.CLOUDINARY_API_KEY!,
  api_secret: process.env.CLOUDINARY_API_SECRET!,
});

export { cloudinary };

export function uploadSlipBuffer(buffer: Buffer, opts?: { folder?: string; publicId?: string }) {
  return recordUpload(() => new Promise<{ secure_url: string; public_id: string }>((resolve, reject) => {
    cloudinary.uploader
      .upload_stream(
        {
          folder: opts?.folder ?? "smart-bill/slips",
          public_id: opts?.publicId,
          resource_type: "image",
        },
        (err, result) => {
          if (err || !result) return reject(err);
          resolve({ secure_url: result.secure_url, public_id: result.public_id });
        }
      )
      .end(buffer);
  }));
}

export function uploadBillReceiptBuffer(buffer: Buffer, opts?: { folder?: string; publicId?: string }) {
  return recordUpload(() => new Promise<{ secure_url: string; public_id: string }>((resolve, reject) => {
    cloudinary.uploader
      .upload_stream(
        {
          folder: opts?.folder ?? "smart-bill/receipts",
          public_id: opts?.publicId,
          resource_type: "image",
        },
        (err, result) => {
          if (err || !result) return reject(err);
          resolve({ secure_url: result.secure_url, public_id: result.public_id });
        }
      )
      .end(buffer);
  }));
}

export async function deleteByPublicId(publicId?: string) {
  if (!publicId) return;
  try {
    await cloudinary.uploader.destroy(publicId, { resource_type: "image" });
  } catch {
    // เงียบไว้ ไม่ให้พังตอนลบไม่สำเร็จ
  }
}

/**
 * Removes a picture for good, or throws, so the caller knows when it is still
 * there (deleteByPublicId above hides that). A picture that is already gone
 * counts as removed: a run that stopped half way can be repeated.
 * `invalidate` clears the copies cached for delivery too; without it the old
 * address can go on showing the picture.
 */
export async function destroyPicture(publicId: string): Promise<void> {
  const answer = (await cloudinary.uploader.destroy(publicId, { resource_type: "image", invalidate: true })) as
    | { result?: string }
    | undefined;
  if (answer?.result !== "ok" && answer?.result !== "not found") {
    throw new Error(`Cloudinary did not remove a picture: ${answer?.result ?? "no answer"}`);
  }
}

/**
 * The public id inside an address this app's uploads were given
 * (".../image/upload/v<number>/<public id>.<type>"), or "" for any other text.
 */
export function publicIdFromUrl(url: unknown): string {
  const own = ownCloudinaryUrl(url);
  const id = own && /^\/[^/]+\/image\/upload\/v\d+\/(.+)\.[a-z0-9]+$/i.exec(new URL(own).pathname)?.[1];
  if (!id) return "";
  try {
    return decodeURIComponent(id);
  } catch {
    return "";
  }
}
