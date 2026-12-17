package inc.`fun`.opendive.editor

actual object EditorPolicy {
    // InputType.TYPE_MASK_CLASS | InputType.TYPE_MASK_VARIATION
    private const val MASK = 0x0000000f or 0x00000ff0

    actual fun sensitive(inputType: Int): Boolean = when (inputType and MASK) {
        0x81, // text | password
        0x91, // text | visible password
        0xe1, // text | web password
        0x12, // number | numeric password
        -> true
        else -> false
    }
}
