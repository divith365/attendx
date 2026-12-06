interface Env {
  API: {
    fetch: (request: Request) => Promise<Response>;
  };
}

export const onRequest = async (context: { request: Request; env: Env }): Promise<Response> => {
  return context.env.API.fetch(context.request);
};
