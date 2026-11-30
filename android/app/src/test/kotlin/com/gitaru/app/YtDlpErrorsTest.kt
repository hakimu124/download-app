package com.gitaru.app

import org.junit.Assert.assertEquals
import org.junit.Test

class YtDlpErrorsTest {
    @Test
    fun `maps access denied and DRM errors without suggesting bypasses`() {
        assertEquals(
            "The source denied access or requires authorization. Gitaru does not bypass login or access controls.",
            friendlyYtDlpError("HTTP Error 403: Forbidden")
        )
        assertEquals(
            "This media uses DRM copy protection. Gitaru does not bypass DRM.",
            friendlyYtDlpError("Widevine DRM protected")
        )
    }

    @Test
    fun `maps expired, rate-limited, and stale-quality errors`() {
        assertEquals(
            "The media is unavailable or the link has expired.",
            friendlyYtDlpError("HTTP Error 410: Gone")
        )
        assertEquals(
            "The source rate-limited this request. Wait and retry.",
            friendlyYtDlpError("HTTP Error 429: Too Many Requests")
        )
        assertEquals(
            "The selected quality is no longer available. Refresh the link and choose an available quality.",
            friendlyYtDlpError("Requested format is not available")
        )
    }

    @Test
    fun `retries temporary transport and server errors only`() {
        assertEquals(true, isRetryableYtDlpError("Read timed out"))
        assertEquals(true, isRetryableYtDlpError("HTTP Error 503: Service Unavailable"))
        assertEquals(true, isRetryableYtDlpError("Server returned HTTP 503."))
        assertEquals(true, isRetryableYtDlpError("HTTP Error 429: Too Many Requests"))
        assertEquals(false, isRetryableYtDlpError("Unsupported URL"))
        assertEquals(false, isRetryableYtDlpError("HTTP Error 403: Forbidden"))
    }
}
