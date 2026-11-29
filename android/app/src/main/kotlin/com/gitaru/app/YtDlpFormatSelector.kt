package com.gitaru.app

internal fun buildYtDlpFormatSelector(format: String, quality: String): String {
    if (format == "audio") return "bestaudio/best"
    if (quality == "best") return "bestvideo*+bestaudio/best"

    val height = Regex("""^(\d{3,4})p$""").matchEntire(quality)?.groupValues?.get(1)
        ?: throw IllegalArgumentException("The selected video quality is not available.")
    return "bestvideo*[height=$height]+bestaudio/best[height=$height]"
}
