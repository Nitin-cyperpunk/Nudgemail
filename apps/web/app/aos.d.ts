declare module "aos" {
  type AOSOptions = {
    duration?: number;
    easing?: string;
    once?: boolean;
    offset?: number;
    disable?: boolean;
  };

  const AOS: {
    init: (options?: AOSOptions) => void;
    refreshHard: () => void;
  };

  export default AOS;
}
