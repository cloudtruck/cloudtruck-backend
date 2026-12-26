// Trim, fit and pad so every truck render has the same framing in a 4:3 box.
const FRAMING = 'e_trim:10/c_fit,w_720,h_480/c_lpad,w_800,h_600,b_white';

// Anchored on the host so a Cloudinary address inside a path or query does not match.
const CLOUDINARY_UPLOAD = /^(https?:\/\/res\.cloudinary\.com\/[^?#]*?\/image\/upload\/)/;

const truckImageUrl = (url) => url && url.replace(CLOUDINARY_UPLOAD, `$1${FRAMING}/`);

export default truckImageUrl;
