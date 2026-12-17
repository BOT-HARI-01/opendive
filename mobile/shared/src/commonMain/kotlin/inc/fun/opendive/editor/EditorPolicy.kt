package inc.`fun`.opendive.editor

/**
 * Platform editor policy. On Android this checks InputType variations; the iOS
 * actual will use UITextField/UITextView secure-text traits.
 */
expect object EditorPolicy {
    /** True for password, visible password, web password, and numeric password fields. */
    fun sensitive(inputType: Int): Boolean
}
