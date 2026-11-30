package com.gitaru.app

internal fun friendlyYtDlpError(message: String?): String {
    val error = message.orEmpty()
    val normalized = error.lowercase()
    return when {
        "drm" in normalized || "widevine" in normalized || "fairplay" in normalized ||
            "playready" in normalized ->
            "This media uses DRM copy protection. Gitaru does not bypass DRM."
        "401" in normalized || "403" in normalized || "login" in normalized ||
            "private" in normalized || "members-only" in normalized ->
            "The source denied access or requires authorization. Gitaru does not bypass login or access controls."
        "429" in normalized || "rate limit" in normalized || "too many requests" in normalized ->
            "The source rate-limited this request. Wait and retry."
        "requested format is not available" in normalized || "requested format not available" in normalized ->
            "The selected quality is no longer available. Refresh the link and choose an available quality."
        "404" in normalized || "410" in normalized || "unavailable" in normalized ->
            "The media is unavailable or the link has expired."
        "unsupported url" in normalized ->
            "This URL is not supported by the Android media extractor."
        "timeout" in normalized || "timed out" in normalized || "connection" in normalized ||
            "network is unreachable" in normalized ->
            "A network error interrupted this request. Check the connection and retry."
        error.isBlank() -> "Could not process this media link."
        else -> error.take(400)
    }
}

internal fun isRetryableYtDlpError(message: String?): Boolean {
    val normalized = message.orEmpty().lowercase()
    return listOf(
        "timeout", "timed out", "connection reset", "connection refused",
        "failed to connect", "temporarily unavailable", "network is unreachable",
        "temporary failure", "unexpected end of stream", "http error 408",
        "http error 425", "http error 429", "http error 5", "http 408",
        "http 425", "http 429", "http 5"
    ).any { it in normalized }
}
