
/**
 * @typedef {{
 *   bytes: Uint8Array<ArrayBuffer>;
 *   offset: number;
 *   chunk_id: string;
 *   inner_id: string;
 *   chunk_length: number;
 *   data_offset: number;
 *   pad_byte: number;
 *   total_size: number;
 * }} RiffChunk
 */

/**
 * @param {Uint8Array<ArrayBuffer>} bytes 
 * @param {number} offset 
 * @returns {RiffChunk?}
 */
function riff_get_chunk(bytes, offset) {
    const chunk_id = new TextDecoder().decode(bytes.slice(offset, offset + 4))
    const chunk_length = new DataView(bytes.slice(offset + 4, offset + 8).buffer).getUint32(0, true)
    
    const is_list = ((chunk_id == "RIFF") || (chunk_id == "LIST"))
    let inner_id;
    if (is_list) inner_id = new TextDecoder().decode(bytes.slice(offset + 8, offset + 12))

    const data_offset = offset + 8 + (is_list ? 4 : 0)

    const pad_byte = (chunk_length % 2);
    const total_size = 4 + 4 + chunk_length + pad_byte;

    return {
        bytes,
        offset,
        chunk_id,
        chunk_length,
        inner_id,
        data_offset,
        pad_byte,
        total_size,
    }
}

/**
 * @typedef {{
 *   cbSizeof: number;
 *   cFrames: number;
 *   cSteps: number;
 *   cx: number;
 *   cy: number;
 *   cBitCount: number;
 *   cPlanes: number;
 *   jifRate: number;
 *   af_icon: boolean;
 *   af_sequence: boolean;
 * }} AniHeader
 */

/**
 * @param {RiffChunk} chunk 
 * @returns {AniHeader}
 */
function parse_ani_header(chunk) {
    const AF_ICON = 0x1
    const AF_SEQUENCE = 0x2

    if (chunk.chunk_id != "anih") {
        throw Error("Invalid preceeding string before ani")
    }
    const dv = new DataView(chunk.bytes.buffer)
    const cbSizeof    = dv.getUint32(chunk.data_offset + 0,  true);    // Should be sizeof(ANIHEADER) = 36 bytes.
    const cFrames     = dv.getUint32(chunk.data_offset + 4,  true);    // Number of frames in the frame list.
    const cSteps      = dv.getUint32(chunk.data_offset + 8,  true);   // Number of steps in the animation loop.
    const cx          = dv.getUint32(chunk.data_offset + 12, true);    // Not used.
    const cy          = dv.getUint32(chunk.data_offset + 16, true);    // Not used.
    const cBitCount   = dv.getUint32(chunk.data_offset + 20, true);    // Not used.
    const cPlanes     = dv.getUint32(chunk.data_offset + 24, true);    // Not used.
    const jifRate     = dv.getUint32(chunk.data_offset + 28, true);    // Default display rate, in jiffies (1/60s).
    
    const flags       = dv.getUint32(chunk.data_offset + 32, true);    // AF_ICON should be set. AF_SEQUENCE is optional.
    const af_icon     = (flags & AF_ICON) != 0;
    const af_sequence = (flags & AF_SEQUENCE) != 0;
    return {
        cbSizeof    ,
        cFrames     ,
        cSteps      ,
        cx          ,
        cy          ,
        cBitCount   ,
        cPlanes     ,
        jifRate     ,
        af_icon     ,
        af_sequence ,
    }
}

/**
 * @param {Uint8Array<ArrayBuffer>} bytes
 */
function parse_icondirentry(bytes) {
    console.log(bytes)
    const dv = new DataView(bytes.buffer)

    let bWidth = dv.getUint8(0);
    if (bWidth == 0) bWidth = 256;

    let bHeight = dv.getUint8(1);
    if (bHeight == 0) bHeight = 256;

    return {
        bWidth,
        bHeight,
        bColorCount     : dv.getUint8(2),
        bReserved       : dv.getUint8(3),
        wPlanes         : dv.getUint16(4, true),
        wBitCount       : dv.getUint16(6, true),
        dwBytesInRes    : dv.getUint32(8, true),
        dwImageOffset   : dv.getUint32(12, true),
    }
}

/**
 * @param {Uint8Array<ArrayBuffer>} bytes
 */
function parse_icondir(bytes) {
    const dv = new DataView(bytes.buffer);
    if (dv.getUint16(0, true) != 0) {
        throw Error("First two bytes of ICONDIR is reserved and should be 0")
    }
    const type = dv.getUint16(2, true);
    let typeString = "";
    switch (type) {
        case 1:
            console.log("Type: ICO")
            typeString = "ICO"
            throw Error(`Expected CUR`)
        case 2:
            console.log("Type: CUR")
            typeString = "CUR"
            break;
        default:
            throw Error(`Invalid ICONDIR type: ${type}`)
    }
    const image_count = dv.getUint16(4, true)
    console.log(`Count: ${image_count}`)

    const images = Array.from({length: image_count}, (_, i) => i).map((i) => {
        return parse_icondirentry(bytes.slice(6 + i * 16, 6 + (i+1) * 16))
    })

    return {
        type : typeString,
        images,
    }
}

/**
 * @param {Uint8Array} icoImageData - The raw image data from the 'icon' chunk (BITMAPINFOHEADER + Color Table + Image Data + Mask Data).
 * @returns {Promise<Blob>}
 */
async function createBmpBlobFromIcoImageData(icoImageData) {
    try {
        if (icoImageData.length < 40) {
            throw new Error("ICO image data too short for DIB header");
        }

        const dibHeader = new DataView(icoImageData.buffer, icoImageData.byteOffset, 40);
        const dibHeaderSize = dibHeader.getUint32(0, true);
        if (dibHeaderSize !== 40) {
            throw new Error(`Unsupported DIB header size: ${dibHeaderSize}, expected 40`);
        }

        const declaredHeight = dibHeader.getInt32(8, true);
        if (declaredHeight <= 0 || declaredHeight % 2 !== 0) {
            throw new Error(`Invalid declared height: ${declaredHeight}, must be positive even number`);
        }
        const actualImageHeight = declaredHeight / 2;

        const width = dibHeader.getInt32(4, true);
        if (width <= 0) {
            throw new Error(`Invalid width: ${width}`);
        }

        const bitCount = dibHeader.getUint16(14, true);
        const compression = dibHeader.getUint32(16, true);
        if (compression !== 0) {
            throw new Error(`Unsupported compression: ${compression}, expected uncompressed`);
        }

        // Calculate color table size
        let colorTableSize = 0;
        if (bitCount <= 8) {
            colorTableSize = (1 << bitCount) * 4;
        }

        const pixelDataOffset = dibHeaderSize + colorTableSize;

        // Calculate row sizes
        const imageRowSize = Math.floor((bitCount * width + 31) / 32) * 4;
        const maskRowSize = Math.floor((width + 31) / 32) * 4; // 1-bit mask

        const imageDataSize = imageRowSize * actualImageHeight;
        const maskDataSize = maskRowSize * actualImageHeight;

        if (pixelDataOffset + imageDataSize + maskDataSize > icoImageData.length) {
            throw new Error("ICO image data truncated");
        }

        const imagePixelData = icoImageData.slice(pixelDataOffset, pixelDataOffset + imageDataSize);
        const maskData = icoImageData.slice(pixelDataOffset + imageDataSize, pixelDataOffset + imageDataSize + maskDataSize);

        let rgba;
        if (bitCount === 32) {
            // 32-bit BGRA with alpha
            rgba = convert32BitToRGBA(imagePixelData, width, actualImageHeight, imageRowSize);
        } else if (bitCount === 24) {
            // 24-bit BGR, use mask for alpha
            rgba = convert24BitWithMaskToRGBA(imagePixelData, maskData, width, actualImageHeight, imageRowSize, maskRowSize);
        } else if (bitCount <= 8) {
            // Palettized, use color table and mask
            const colorTable = icoImageData.slice(dibHeaderSize, dibHeaderSize + colorTableSize);
            rgba = convertPalettizedWithMaskToRGBA(imagePixelData, maskData, colorTable, width, actualImageHeight, imageRowSize, maskRowSize, bitCount);
        } else {
            throw new Error(`Unsupported bit count: ${bitCount}`);
        }

        const imageData = new ImageData(rgba, width, actualImageHeight);
        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = actualImageHeight;
        const ctx = canvas.getContext('2d');
        ctx.putImageData(imageData, 0, 0);

        return new Promise((resolve, reject) => {
            canvas.toBlob(blob => {
                if (blob) {
                    resolve(blob);
                } else {
                    reject(new Error("Failed to create PNG blob"));
                }
            }, 'image/png');
        });
    } catch (error) {
        console.error("Error in createBmpBlobFromIcoImageData:", error);
        throw error; // Re-throw to let caller handle
    }
}

/**
 * Convert 32-bit BGRA to RGBA, flipping rows.
 */
function convert32BitToRGBA(imagePixelData, width, height, rowSize) {
    const rgba = new Uint8ClampedArray(width * height * 4);
    for (let y = 0; y < height; y++) {
        const srcY = height - 1 - y;
        const srcRowOffset = srcY * rowSize;
        const dstRowOffset = y * width * 4;
        for (let x = 0; x < width; x++) {
            const srcPixelOffset = srcRowOffset + x * 4;
            const dstPixelOffset = dstRowOffset + x * 4;
            rgba[dstPixelOffset] = imagePixelData[srcPixelOffset + 2]; // R
            rgba[dstPixelOffset + 1] = imagePixelData[srcPixelOffset + 1]; // G
            rgba[dstPixelOffset + 2] = imagePixelData[srcPixelOffset]; // B
            rgba[dstPixelOffset + 3] = imagePixelData[srcPixelOffset + 3]; // A
        }
    }
    return rgba;
}

/**
 * Convert 24-bit BGR with 1-bit mask to RGBA, flipping rows.
 */
function convert24BitWithMaskToRGBA(imagePixelData, maskData, width, height, imageRowSize, maskRowSize) {
    const rgba = new Uint8ClampedArray(width * height * 4);
    for (let y = 0; y < height; y++) {
        const srcY = height - 1 - y;
        const srcImageRowOffset = srcY * imageRowSize;
        const srcMaskRowOffset = srcY * maskRowSize;
        const dstRowOffset = y * width * 4;
        for (let x = 0; x < width; x++) {
            const srcPixelOffset = srcImageRowOffset + x * 3;
            const dstPixelOffset = dstRowOffset + x * 4;
            rgba[dstPixelOffset] = imagePixelData[srcPixelOffset + 2]; // R
            rgba[dstPixelOffset + 1] = imagePixelData[srcPixelOffset + 1]; // G
            rgba[dstPixelOffset + 2] = imagePixelData[srcPixelOffset]; // B
            // Check mask bit
            const maskByteIndex = srcMaskRowOffset + Math.floor(x / 8);
            const maskBit = (maskData[maskByteIndex] >> (7 - (x % 8))) & 1;
            rgba[dstPixelOffset + 3] = maskBit ? 0 : 255; // 1 = transparent
        }
    }
    return rgba;
}

/**
 * Convert palettized with mask to RGBA, flipping rows.
 */
function convertPalettizedWithMaskToRGBA(imagePixelData, maskData, colorTable, width, height, imageRowSize, maskRowSize, bitCount) {
    const rgba = new Uint8ClampedArray(width * height * 4);
    const palette = new Uint8Array(colorTable);
    for (let y = 0; y < height; y++) {
        const srcY = height - 1 - y;
        const srcImageRowOffset = srcY * imageRowSize;
        const srcMaskRowOffset = srcY * maskRowSize;
        const dstRowOffset = y * width * 4;
        for (let x = 0; x < width; x++) {
            // Get palette index
            let index;
            if (bitCount === 8) {
                index = imagePixelData[srcImageRowOffset + x];
            } else if (bitCount === 4) {
                const byte = imagePixelData[srcImageRowOffset + Math.floor(x / 2)];
                index = (x % 2 === 0) ? (byte >> 4) : (byte & 0xF);
            } else if (bitCount === 1) {
                const byte = imagePixelData[srcImageRowOffset + Math.floor(x / 8)];
                index = (byte >> (7 - (x % 8))) & 1;
            } else {
                throw new Error(`Unsupported bit count for palettized: ${bitCount}`);
            }
            const colorOffset = index * 4;
            const dstPixelOffset = dstRowOffset + x * 4;
            rgba[dstPixelOffset] = palette[colorOffset + 2]; // R
            rgba[dstPixelOffset + 1] = palette[colorOffset + 1]; // G
            rgba[dstPixelOffset + 2] = palette[colorOffset]; // B
            // Check mask bit
            const maskByteIndex = srcMaskRowOffset + Math.floor(x / 8);
            const maskBit = (maskData[maskByteIndex] >> (7 - (x % 8))) & 1;
            rgba[dstPixelOffset + 3] = maskBit ? 0 : 255; // 1 = transparent
        }
    }
    return rgba;
}

/**
 * @param {Uint8Array<ArrayBuffer>} bytes
 */
function parse_ico_file(bytes) {
    const icondir = parse_icondir(bytes)
    const images = icondir.images.map((image_info) => {
        const imageBytes = bytes.slice(image_info.dwImageOffset, image_info.dwImageOffset + image_info.dwBytesInRes)
        let png = false;
        if (array_eq(imageBytes.slice(0, PNG_SIGNATURE.length), PNG_SIGNATURE)) {
            console.log("This is a PNG");
            png = true
        }
        else {
            console.log("This is a BMP");
        }
        return {
            width   : image_info.bWidth,
            height  : image_info.bHeight,
            type    : png ? "PNG" : "BMP",
            hotspotLeft : image_info.wPlanes,
            hotspotTop  : image_info.wBitCount,
            bytes   : imageBytes,
        }
    })

    return {
        type : icondir.type,
        images
    }
}

/**
 * @param {RiffChunk} list 
 */
function parse_frames(list) {
    const icons = []
    let current = list.data_offset;
    while (current < list.offset + list.total_size) {
        const chunk = riff_get_chunk(list.bytes, current);
        if (chunk == null) continue;

        if (chunk.chunk_id == "icon") {
            const data = chunk.bytes.slice(chunk.data_offset, chunk.data_offset + chunk.chunk_length);
            console.log("----------------------")
            console.log("ICON")
            const ico = parse_ico_file(data)
            console.log(ico)
            icons.push(ico)
        }
        else {
            console.error(`Expected chunk_id "icon" but got ${chunk.chunk_id}`)
        }

        current += chunk.total_size;
    }
    return icons
}

class AniData {
    /** @type {AniHeader}  */
    header;
    /** @type {number[]} */
    sequence;
    /** @type {number[]} */
    rate;
    /** @type {IcoFrame[]} */
    frames;

    constructor() {
        
    }
}

function array_eq(a, b) {
  // First, check if they are the same length
  if (a.length !== b.length) {
    return false;
  }
  // Then, check each byte
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) {
      return false;
    }
  }
  return true;
}

const PNG_SIGNATURE = [0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]


/*------------------------------------------------------------------------------------------------*/

/**
 * @param {Uint8Array<ArrayBuffer>} bytes 
 */
async function load(bytes) {

    const riff_root = riff_get_chunk(bytes, 0)
    console.log(riff_root)
    if ((riff_root.chunk_id != "RIFF") || (riff_root.inner_id != "ACON")) {
        throw Error("Not an ANI file");
    }

    console.log("------------------------------------------")

    let cursor = new AniData();

    let current = riff_root.data_offset;

    let max_size = riff_root.total_size;
    if (riff_root.total_size > bytes.length) max_size = bytes.length;

    while (current < max_size) {
        const chunk = riff_get_chunk(bytes, current);

        console.log("----------------------")
        switch (chunk.chunk_id) {
            case "anih":
                console.log("ANI HEADER:")
                cursor.header = parse_ani_header(chunk)
                console.log(cursor.header)
                break;
            case "seq ":
                console.error("TODO: seq");
                break;
            case "rate":
                console.error("TODO: rate");
                break;
            case "LIST":
                switch (chunk.inner_id) {
                    case "fram":
                        cursor.frames = parse_frames(chunk)
                        break;
                    default:
                        console.error(`Unknown list type: "${chunk.inner_id}"`);
                        break;
                }
                break
            default:
                console.error(`Unknown chunk id: "${chunk.chunk_id}"`);
                break;
        }
        current += chunk.total_size;
    }

    console.log("------------------------------------------")

   return cursor;
}

/**
 * 
 * @param {HTMLElement} container 
 * @param {AniData} cursor 
 */
async function append_cursor_preview(container, cursor, name, interactive = true) {
    const div = document.createElement("div")
    div.classList.add("preview")

    /** @type {HTMLCanvasElement} */
    const canvas = document.createElement("canvas")
    const ctx = canvas.getContext("2d")

    const controls = document.createElement("div")
    
    const deleteButton = document.createElement("button")
    deleteButton.textContent = "🗑️"
    deleteButton.classList.add("preview-delete")
    controls.appendChild(deleteButton)

    const nameSpan = document.createElement("span")
    nameSpan.textContent = name;

    const downloadButton = document.createElement("button")
    downloadButton.style.setProperty("display", "block")
    downloadButton.textContent = "Download hlc"

    div.appendChild(canvas)
    if (interactive) {
        div.appendChild(controls)
        div.appendChild(nameSpan)
        div.appendChild(downloadButton)
    }
    container.appendChild(div)

    downloadButton.addEventListener("click", async () => {
        const dcanvas = document.createElement("canvas")
        const dctx = dcanvas.getContext("2d")

        zip = JSZip()

        const meta = [
            "resize_algorithm = nearest",
            `hotspot_x = ${cursor.frames[0].images[0].hotspotLeft / cursor.frames[0].images[0].width}`,
            `hotspot_y = ${cursor.frames[0].images[0].hotspotTop / cursor.frames[0].images[0].height}`,
            ""
        ]

        for (let fi = 0; fi < cursor.frames.length; fi++) {
            const frame = cursor.frames[fi];
            for (let ii = 0; ii < frame.images.length; ii++) {
                const image = frame.images[ii];
                
                dcanvas.width = image.width;
                dcanvas.height = image.height;

                const blob = await createBmpBlobFromIcoImageData(image.bytes)
                const imageUrl = URL.createObjectURL(blob)
                const img = new Image();
                img.src = imageUrl;

                await new Promise((resolve) => {img.onload = resolve}) 

                dctx.clearRect(0, 0, dcanvas.width, dcanvas.height)
                dctx.drawImage(img, 0, 0)
                
                const png = await new Promise((resolve) => {dcanvas.toBlob(resolve, "image/png")})
                
                const timeout = Math.round(cursor.header.jifRate * 1000 / 60)
                const filename = `${name}-${fi}-x${image.height}.png`.replace(" ", "_")

                const hl_line = `define_size = ${image.height}, ${filename}, ${timeout}`;

                console.log("Frame: ", fi)
                console.log("Height: ", image.height)
                console.log("Timeout: ", timeout)
                console.log(filename, png)
                
                zip.file(filename, png)

                console.log(hl_line)
                meta.push(hl_line)
            }
        }
        zip.file("meta.hl", meta.join("\n"))
        console.log(zip)

        downloadBlob(await zip.generateAsync({type: "blob"}), `${name}.hlc`)
    })

    // Set the canvas size using the first frame
    canvas.width = cursor.frames[0].images[cursor.frames[0].images.length - 1].width;
    div.style.setProperty("width", `${canvas.width}px`);
    canvas.height = cursor.frames[0].images[cursor.frames[0].images.length - 1].height;
    // div.style.setProperty("height", `${canvas.height + 20}px`);
    
    console.log(cursor)
    
    let i = 0;
    const animate = async () => {
        const imageIndex = cursor.frames[i].images.length - 1;

        const blob = await createBmpBlobFromIcoImageData(cursor.frames[i].images[imageIndex].bytes)
        const imageUrl = URL.createObjectURL(blob)
        const img = new Image();
        img.src = imageUrl;
        
        img.onload = () => {
            ctx.clearRect(0, 0, canvas.width, canvas.height)
            ctx.drawImage(img, 0, 0)
            
            const hx = cursor.frames[i].images[imageIndex].hotspotLeft
            const hy = cursor.frames[i].images[imageIndex].hotspotTop

            ctx.fillStyle = "#000000aa"
            ctx.strokeStyle = "red"
            ctx.lineWidth = 2
            ctx.beginPath();
            ctx.ellipse(hx, hy, 10, 10, 0, 0, Math.PI * 2)
            ctx.fill();
            ctx.stroke()
        }

        i++;
        if (i >= cursor.frames.length) i = 0;
        const timeoutId = setTimeout(animate, cursor.header.jifRate * 1000 / 60);
        deleteButton.onclick = () => { 
            // Stop the animation
            clearTimeout(timeoutId);
            // Delete yourself
            div.remove();
        }
    };
    animate();
}

document.getElementById("cursor_uploader").addEventListener("input", async (ev) => {
    /** @type {File[]} */
    const files = ev.target.files;
    const file_count = files.length;
    for(let i = 0; i < file_count; i++) {
        const file = files[i];
        const bytes = new Uint8Array(await file.arrayBuffer());
        const cursor = await load(bytes);
        const filepath = file.name.split("/")
        await append_cursor_preview(document.getElementById("preview-container"), cursor, filepath[filepath.length - 1].split(".ani")[0]);
    }
})

function downloadBlob(blob, file_name) {
    const a = document.createElement("a");
    const url = URL.createObjectURL(blob)
    a.href = url;
    a.download = file_name;
    a.click();
    window.URL.revokeObjectURL(url);
}

// const NOIIRE = [
//     './noiire/Hollow Knight - Hornet Cursor/Hornet alt.ani',
//     './noiire/Hollow Knight - Hornet Cursor/Hornet busy.ani',
//     './noiire/Hollow Knight - Hornet Cursor/Hornet dgn1.ani',
//     './noiire/Hollow Knight - Hornet Cursor/Hornet dgn2.ani',
//     './noiire/Hollow Knight - Hornet Cursor/Hornet hand.ani',
//     './noiire/Hollow Knight - Hornet Cursor/Hornet help.ani',
//     './noiire/Hollow Knight - Hornet Cursor/Hornet horz.ani',
//     './noiire/Hollow Knight - Hornet Cursor/Hornet link.ani',
//     './noiire/Hollow Knight - Hornet Cursor/Hornet location.ani',
//     './noiire/Hollow Knight - Hornet Cursor/Hornet move.ani',
//     './noiire/Hollow Knight - Hornet Cursor/Hornet normal.ani',
//     './noiire/Hollow Knight - Hornet Cursor/Hornet person.ani',
//     './noiire/Hollow Knight - Hornet Cursor/Hornet precision.ani',
//     './noiire/Hollow Knight - Hornet Cursor/Hornet text.ani',
//     './noiire/Hollow Knight - Hornet Cursor/Hornet unavailable.ani',
//     './noiire/Hollow Knight - Hornet Cursor/Hornet vert.ani',
//     './noiire/Hollow Knight - Hornet Cursor/Hornet work.ani',
// ]

// async function main() {
//     for (let i = 0; i < NOIIRE.length; i++) {
//         const url = NOIIRE[i]
//         const parts = url.split("/")
//         const last = parts[parts.length - 1]
//         const name = last.split(".ani")[0]

//         const res = await fetch(url)
//         const bytes = await res.bytes()
//         const cursor = await load(bytes)
        
//         append_cursor_preview(document.getElementById("preview-container"), cursor, name)
//         console.log(cursor)
    
//     }
// }

// const CURSORNAMES = [
//     "base_arrow_down",
//     "base_arrow_up",
//     "basic_arrow",
//     "boat",
//     "bottom_left_corner",
//     "bottom_right_corner",
//     "bottom_side",
//     "bottom_tee",
//     "center_ptr",
//     "circle",
//     "cross",
//     "dot_box_mask",
//     "dot",
//     "double_arrow",
//     "draped_box",
//     "exchange",
//     "fleur",
//     "gumby",
//     "hand1",
//     "hand2",
//     "left_ptr",
//     "left_ptr_watch",
//     "left_side",
//     "left_tee",
//     "ll_angle",
//     "lr_angle",
//     "pencil",
//     "pirate",
//     "question_arrow",
//     "right_ptr",
//     "right_side",
//     "right_tee",
//     "sailboat",
//     "sb_down_arrow",
//     "sb_h_double_arrow",
//     "sb_left_arrow",
//     "sb_right_arrow",
//     "sb_up_arrow",
//     "sb_v_double_arrow",
//     "shuttle",
//     "sizing",
//     "target",
//     "top_left_corner",
//     "top_right_corner",
//     "top_side",
//     "top_tee",
//     "trek",
//     "ul_angle",
//     "ur_angle",
//     "watch",
//     "X_cursor",
//     "xterm",
// ]

// async function append_cursor_matcher(cname) {
//     const div = document.createElement("div")

//     const img = new Image();
//     img.src = `./cursors/whiteglass/${cname}-64.png`
//     await new Promise((resolve, reject)=>{
//         img.onload = ()=>{resolve()};
//         img.onerror = ()=>{reject()};
//     });

//     const canvas = document.createElement("canvas")
//     canvas.title = cname
//     canvas.width = img.width
//     canvas.height = img.height
//     const ctx = canvas.getContext("2d")
//     div.appendChild(canvas)

//     const config_res = await fetch(`./cursors/whiteglass/${cname}.cfg`)
//     const config = await config_res.text()
//     const lines = config.split("\n")
//     const line = lines[lines.length - 2]
//     const [a, b, c, name] = line.split(" ")

//     ctx.drawImage(img, 0, 0)
//     ctx.fillStyle = "blue"
//     ctx.strokeStyle = "red"
//     ctx.lineWidth = 2
//     ctx.beginPath();
//     ctx.ellipse(b, c, 5, 5, 0, 0, Math.PI * 2)
//     ctx.fill();
//     ctx.stroke()

//     const arrow = document.createElement("img")
//     arrow.src = "./arrow-right-bold.svg"
//     arrow.height = img.height
    
//     div.appendChild(arrow)
//     document.getElementById("match-container").appendChild(div)
// }

// for (let i = 0; i < CURSORNAMES.length; i++) {
//     const cname = CURSORNAMES[i];

//     append_cursor_matcher(cname)
// }

// main()