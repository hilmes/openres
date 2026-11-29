"use client";
import { createContext, useContext, type ReactNode } from "react";

const PublicDemo = createContext(false);

export function PublicDemoProvider({ children }: { children: ReactNode }) {
  return <PublicDemo.Provider value={true}>{children}</PublicDemo.Provider>;
}

export function usePublicDemo() {
  return useContext(PublicDemo);
}
