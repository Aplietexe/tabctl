/** Nothing more comes into a PDF, a picture or plain text, however little text it has. */
export const canGrow = (): boolean => /html|xml/.test(document.contentType);
