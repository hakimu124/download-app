package com.gitaru.app

import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Test

class YtDlpFormatSelectorTest {
    @Test
    fun `best video requests best video and audio with fallback`() {
        assertEquals("bestvideo*+bestaudio/best", buildYtDlpFormatSelector("video", "best"))
    }

    @Test
    fun `selected resolution uses an exact height for both separate and combined streams`() {
        assertEquals(
            "bestvideo*[height=720]+bestaudio/best[height=720]",
            buildYtDlpFormatSelector("video", "720p")
        )
    }

    @Test
    fun `audio selection requests audio only`() {
        assertEquals("bestaudio/best", buildYtDlpFormatSelector("audio", "original"))
    }

    @Test
    fun `unknown video quality is rejected`() {
        assertThrows(IllegalArgumentException::class.java) {
            buildYtDlpFormatSelector("video", "original")
        }
    }
}
