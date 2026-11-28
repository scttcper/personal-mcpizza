import { createContext } from 'react';

/** Opens the "how this tool works" view for a tool, from anywhere in the chat. */
export const ShowToolContext = createContext<(name: string) => void>(() => {});
