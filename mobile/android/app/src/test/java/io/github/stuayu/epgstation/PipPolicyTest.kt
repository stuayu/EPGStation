package io.github.stuayu.epgstation

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class PipPolicyTest {
    @Test
    fun entersPipWhenWatchingWithPreferenceOnAndSupported() {
        assertTrue(
            PipPolicy.shouldEnterPictureInPicture(
                sdkInt = 34,
                pipSupported = true,
                hasPlaybackContext = true,
                pipPreferred = true,
            )
        )
    }

    @Test
    fun doesNotEnterPipWithoutPlaybackContext() {
        assertFalse(
            PipPolicy.shouldEnterPictureInPicture(
                sdkInt = 34,
                pipSupported = true,
                hasPlaybackContext = false,
                pipPreferred = true,
            )
        )
    }

    @Test
    fun doesNotEnterPipWhenPreferenceIsOff() {
        assertFalse(
            PipPolicy.shouldEnterPictureInPicture(
                sdkInt = 34,
                pipSupported = true,
                hasPlaybackContext = true,
                pipPreferred = false,
            )
        )
    }

    @Test
    fun doesNotEnterPipWhenUnsupportedOrBelowMinSdk() {
        assertFalse(
            PipPolicy.shouldEnterPictureInPicture(
                sdkInt = 34,
                pipSupported = false,
                hasPlaybackContext = true,
                pipPreferred = true,
            )
        )
        assertFalse(
            PipPolicy.shouldEnterPictureInPicture(
                sdkInt = PipPolicy.MIN_SDK - 1,
                pipSupported = true,
                hasPlaybackContext = true,
                pipPreferred = true,
            )
        )
    }

    @Test
    fun entersPipAtMinSdk() {
        assertTrue(
            PipPolicy.shouldEnterPictureInPicture(
                sdkInt = PipPolicy.MIN_SDK,
                pipSupported = true,
                hasPlaybackContext = true,
                pipPreferred = true,
            )
        )
    }

    @Test
    fun switchesToAudioOnStopOnlyOutsidePip() {
        assertTrue(PipPolicy.shouldSwitchToAudioOnStop(isInPictureInPictureMode = false))
        assertFalse(PipPolicy.shouldSwitchToAudioOnStop(isInPictureInPictureMode = true))
    }

    @Test
    fun autoEnterRequiresApi31AndSamePolicyAsEnter() {
        assertFalse(
            PipPolicy.shouldAutoEnter(
                sdkInt = PipPolicy.AUTO_ENTER_MIN_SDK - 1,
                pipSupported = true,
                hasPlaybackContext = true,
                pipPreferred = true,
            )
        )
        assertTrue(
            PipPolicy.shouldAutoEnter(
                sdkInt = PipPolicy.AUTO_ENTER_MIN_SDK,
                pipSupported = true,
                hasPlaybackContext = true,
                pipPreferred = true,
            )
        )
        assertFalse(
            PipPolicy.shouldAutoEnter(
                sdkInt = 34,
                pipSupported = true,
                hasPlaybackContext = true,
                pipPreferred = false,
            )
        )
    }

    @Test
    fun minSdkConstantsAreStable() {
        assertEquals(26, PipPolicy.MIN_SDK)
        assertEquals(31, PipPolicy.AUTO_ENTER_MIN_SDK)
    }
}
